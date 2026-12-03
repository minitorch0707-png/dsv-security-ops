import http from 'node:http';
import { randomUUID } from 'node:crypto';
import QRCode from 'qrcode';
import { DateTime } from 'luxon';
import {
  CHECK_STATUS_HELP, CONFIRMATION_MESSAGE, FORM_DESCRIPTION, FORM_SCHEMA_VERSION, FORM_TITLE, QUESTIONS, SECTIONS,
} from '../../core/form-schema';
import { slotsForServiceRange, addDays } from '../../core/roster';
import { SYNTHETIC_GUARDS } from '../../../fixtures/synthetic';
import { dispatchOutbox } from '../notify/outbox';
import { ingest } from '../../store/pipeline';
import type { Runtime } from '../../worker/runtime';
import type { IntakeEnvelope } from '../../core/types';

/**
 * SYNTHETIC DEMO guard intake. Simulates the cloud side (Forms → Flow → SharePoint → alert)
 * on this machine so the full pipeline can be exercised without a tenant. It is NOT an
 * authenticated DSV submission path: identities are synthetic and self-selected.
 * Binds to 127.0.0.1 unless the explicit LAN preview option is turned on.
 */
export type DemoIntake = { url: string; port: number; host: string; close(): Promise<void> };

const MAX_BODY = 64 * 1024;

export function startDemoIntake(rt: Runtime, opts: { port?: number; lan?: boolean; onIngest?: (r: unknown) => void } = {}): Promise<DemoIntake> {
  if (rt.env !== 'demo') return Promise.reject(new Error('The demo intake only runs in the demo environment.'));
  const host = opts.lan ? '0.0.0.0' : '127.0.0.1';
  const port = opts.port ?? rt.app.intake.demoPort;
  const server = http.createServer(async (req, res) => {
    const sec = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store', 'x-frame-options': 'DENY' };
    try {
      const url = new URL(req.url ?? '/', 'http://x');
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/f')) {
        res.writeHead(200, { ...sec, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'none'; base-uri 'none'" });
        return res.end(formHtml());
      }
      if (req.method === 'GET' && url.pathname === '/form.js') { res.writeHead(200, { ...sec, 'content-type': 'text/javascript; charset=utf-8' }); return res.end(FORM_JS); }
      if (req.method === 'GET' && url.pathname === '/form.css') { res.writeHead(200, { ...sec, 'content-type': 'text/css; charset=utf-8' }); return res.end(FORM_CSS); }
      if (req.method === 'GET' && url.pathname === '/schema.json') {
        res.writeHead(200, { ...sec, 'content-type': 'application/json' });
        return res.end(JSON.stringify({ version: FORM_SCHEMA_VERSION, sections: SECTIONS, questions: QUESTIONS, guards: SYNTHETIC_GUARDS, statusHelp: CHECK_STATUS_HELP, confirmation: CONFIRMATION_MESSAGE }));
      }
      if (req.method === 'GET' && url.pathname === '/api/suggest') {
        res.writeHead(200, { ...sec, 'content-type': 'application/json' });
        return res.end(JSON.stringify(suggest(rt)));
      }
      if (req.method === 'GET' && url.pathname === '/qr.png') {
        res.writeHead(200, { ...sec, 'content-type': 'image/png' });
        return res.end(await QRCode.toBuffer(rt.app.intake.formUrl || `http://127.0.0.1:${port}/f`, { errorCorrectionLevel: 'M', margin: 2, width: 512 }));
      }
      if (req.method === 'GET' && url.pathname === '/health') { res.writeHead(200, { ...sec, 'content-type': 'application/json' }); return res.end('{"ok":true,"mode":"synthetic-demo"}'); }
      if (req.method === 'POST' && url.pathname === '/api/submit') {
        const ct = req.headers['content-type'] ?? '';
        if (!ct.startsWith('application/json')) { res.writeHead(415, sec); return res.end(); }
        const origin = req.headers.origin;
        if (origin && new URL(origin).host !== req.headers.host) { res.writeHead(403, sec); return res.end(); }
        const body = await readBody(req);
        const j = JSON.parse(body) as { submissionId?: string; demoUser?: string; answers?: Record<string, unknown> };
        if (!j.submissionId || !/^[0-9a-f-]{36}$/i.test(j.submissionId) || !j.answers || typeof j.answers !== 'object') { res.writeHead(400, { ...sec, 'content-type': 'application/json' }); return res.end('{"error":"bad request"}'); }
        const guard = SYNTHETIC_GUARDS.find((g) => g.upn === j.demoUser);
        if (!guard) { res.writeHead(400, { ...sec, 'content-type': 'application/json' }); return res.end('{"error":"choose a synthetic demo user"}'); }
        const now = new Date().toISOString();
        const answers: Record<string, unknown> = {};
        for (const q of QUESTIONS) if (j.answers[q.key] !== undefined && j.answers[q.key] !== '') answers[q.key] = j.answers[q.key];
        const env: IntakeEnvelope = {
          transport: 'demo-web', environment: 'demo', tenantId: 'demo', formId: 'demo-form-v1', responseId: j.submissionId, schemaVersion: FORM_SCHEMA_VERSION,
          responder: { upn: guard.upn, displayName: guard.name, source: 'demo_unauthenticated' },
          submittedAt: { raw: now, utc: now, source: 'demo_server_receipt' }, receivedAtUtc: now, answers, raw: { body: j, userAgent: String(req.headers['user-agent'] ?? '').slice(0, 200) },
        };
        const r = ingest(rt.db, rt.site, env);
        // Simulated cloud alert path: dispatch immediately, independent of the desktop UI.
        const d = await dispatchOutbox(rt.db, rt.sink);
        opts.onIngest?.(r);
        res.writeHead(200, { ...sec, 'content-type': 'application/json' });
        return res.end(JSON.stringify({ ok: true, demo: true, duplicate: r.duplicateDelivery, receiptId: r.displayId, status: r.status, alertsQueued: r.alertKeys.length, delivered: d.delivered, warnings: r.issues.filter((i) => i.severity !== 'info').map((i) => i.message) }));
      }
      res.writeHead(404, sec);
      res.end('Not found');
    } catch (e) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'server error', detail: (e as Error).message.slice(0, 200) }));
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const p = (server.address() as { port: number }).port;
      resolve({ url: `http://127.0.0.1:${p}/f`, port: p, host, close: () => new Promise((r) => server.close(() => r())) });
    });
  });
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let n = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => { n += c.length; if (n > MAX_BODY) { reject(new Error('body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** Schedule suggestion actually implemented in the demo: the shift whose on-time window contains now. */
function suggest(rt: Runtime) {
  const nowIso = new Date().toISOString();
  const today = DateTime.now().setZone(rt.site.timeZone).toISODate()!;
  const slots = slotsForServiceRange(rt.site, addDays(today, -1), addDays(today, 1)).filter((s) => !s.cancelled);
  const cur = slots.filter((s) => s.earliestOnTimeUtc <= nowIso && nowIso < s.endUtc).sort((a, b) => b.startUtc.localeCompare(a.startUtc))[0];
  return cur ? { shift_start_date: cur.startLocalDate, shift_type: cur.shiftType, slotId: cur.displayId, startLocal: cur.startLocal } : null;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

function formHtml() {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(FORM_TITLE)} — DEMO</title><link rel="stylesheet" href="/form.css"></head><body>
<div class="demo-banner" role="note"><b>SYNTHETIC DEMO</b> — not an authenticated DSV form. Do not enter real names, events or site details.</div>
<main><header><div class="wm">DSV</div><h1>${esc(FORM_TITLE)}</h1><p class="desc">${esc(FORM_DESCRIPTION)}</p></header>
<div id="app" aria-live="polite"><p>Loading…</p></div></main><script src="/form.js"></script></body></html>`;
}

const FORM_CSS = `
:root{--blue:#002664;--ink:#111;--line:#c9ced6;--bg:#f4f6f9;--err:#a40000}
*{box-sizing:border-box}body{margin:0;font:16px/1.45 -apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:var(--ink);background:var(--bg)}
.demo-banner{background:#fff3cd;border-bottom:2px solid #b58900;padding:8px 12px;font-size:14px}
main{max-width:720px;margin:0 auto;padding:12px}
header{background:#fff;border-top:6px solid var(--blue);padding:14px;border-radius:6px;margin-bottom:12px}
.wm{font-weight:900;color:var(--blue);letter-spacing:2px}h1{font-size:21px;margin:4px 0}.desc{margin:0;color:#333;font-size:14px}
section{background:#fff;border-radius:6px;padding:14px;margin-bottom:12px}h2{font-size:18px;margin:0 0 6px;color:var(--blue)}
.q{padding:10px 0;border-top:1px solid #eee}.q:first-of-type{border-top:0}
.qt{font-weight:600}.req{color:var(--err)}.help{font-size:13px;color:#444;margin:2px 0 6px}
.opts{display:flex;flex-wrap:wrap;gap:6px}.opts label{flex:1 1 140px;border:2px solid var(--line);border-radius:6px;padding:10px;min-height:44px;cursor:pointer;display:flex;gap:8px;align-items:center;background:#fff}
.opts input{width:20px;height:20px;margin:0}.opts label:has(input:checked){border-color:var(--blue);background:#e8eef8;font-weight:600}
.status .opts label{flex:1 1 45%}
input[type=date],input[type=text],textarea,select{width:100%;font:inherit;padding:10px;border:2px solid var(--line);border-radius:6px;min-height:44px}
textarea{min-height:84px}
.err{color:var(--err);font-size:14px;margin-top:4px}.q.invalid{background:#fff0f0}
.nav{display:flex;gap:8px;justify-content:space-between}button{font:inherit;font-weight:700;padding:12px 18px;min-height:48px;border-radius:6px;border:2px solid var(--blue);background:var(--blue);color:#fff;cursor:pointer}
button.secondary{background:#fff;color:var(--blue)}button:focus-visible,input:focus-visible,textarea:focus-visible,label:focus-within{outline:3px solid #f0a500;outline-offset:2px}
.suggest{background:#e8eef8;border-left:4px solid var(--blue);padding:8px;font-size:14px;margin:6px 0}
.receipt{border:2px dashed #b58900;padding:12px;background:#fffbe6}.who{font-size:14px;margin-bottom:8px}
.progress{font-size:13px;color:#333;margin-bottom:6px}
`;

/** Vanilla client: renders the shared schema, applies the same branching as the Forms build, validates, retries with a stable submission id. */
const FORM_JS = `
(function(){
'use strict';
var S, state={answers:{}, path:['A'], idx:0, submissionId:null, user:null};
var app=document.getElementById('app');
function el(t,a,c){var e=document.createElement(t);if(a)for(var k in a){if(k==='text')e.textContent=a[k];else e.setAttribute(k,a[k]);}(c||[]).forEach(function(x){if(x)e.appendChild(x)});return e}
function uuid(){return (crypto.randomUUID?crypto.randomUUID():'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,function(c){var r=Math.random()*16|0;return (c==='x'?r:(r&3|8)).toString(16)}))}
function sectionPath(t,h){if(t==='shift_update')return['A','D','Z'];if(t==='correction')return['A','E','Z'];if(t==='start_checklist')return h==='yes'?['A','B','C_flag','C','Z']:['A','B','C_flag','Z'];return['A']}
function visible(q){if(!q.showIf)return true;return q.showIf.in.indexOf(state.answers[q.showIf.key])>=0}
function qs(sec){return S.questions.filter(function(q){return q.section===sec&&visible(q)})}
function render(){
  app.innerHTML='';
  var who=el('div',{class:'who'});
  var sel=el('select',{'aria-label':'Synthetic demo sign-in'});sel.appendChild(el('option',{value:'',text:'Demo sign-in: choose a synthetic guard'}));
  S.guards.forEach(function(g){var o=el('option',{value:g.upn,text:g.name+' — '+g.upn});if(state.user===g.upn)o.selected=true;sel.appendChild(o)});
  sel.onchange=function(){state.user=sel.value;try{localStorage.setItem('demoUser',sel.value)}catch(e){}};
  who.appendChild(el('label',{text:'Signed in as (synthetic): '},[sel]));app.appendChild(who);
  var secId=state.path[state.idx];var sec=S.sections.filter(function(s){return s.id===secId})[0];
  app.appendChild(el('div',{class:'progress',text:'Step '+(state.idx+1)+' of '+state.path.length+(state.path.length===1?' (more steps follow)':'')}));
  var box=el('section',{'aria-labelledby':'h-'+secId},[el('h2',{id:'h-'+secId,text:sec.title})]);
  if(sec.description)box.appendChild(el('p',{class:'help',text:sec.description}));
  if(secId==='A'&&S.suggest){box.appendChild(el('div',{class:'suggest',text:'Suggested from the roster and the current time: '+label('shift_type',S.suggest.shift_type)+' that started '+S.suggest.shift_start_date+'. Change it if you are reporting a different shift.'}))}
  qs(secId).forEach(function(q){box.appendChild(renderQ(q))});
  app.appendChild(box);
  var nav=el('div',{class:'nav'});
  if(state.idx>0){var b=el('button',{type:'button',class:'secondary',text:'Back'});b.onclick=function(){state.idx--;render()};nav.appendChild(b)}else nav.appendChild(el('span'));
  var last=state.idx===state.path.length-1&&state.path.length>1;
  var n=el('button',{type:'button',text:last?'Submit':'Next'});n.onclick=function(){if(!validate(secId))return;recompute();if(last)submit(n);else{state.idx++;render();window.scrollTo(0,0)}};
  nav.appendChild(n);app.appendChild(nav);
  var f=app.querySelector('input,textarea');if(f&&state.idx>0)f.focus();
}
function label(k,code){var q=S.questions.filter(function(x){return x.key===k})[0];var c=(q&&q.choices||[]).filter(function(c){return c.code===code})[0];return c?c.label:code}
function renderQ(q){
  var id='q-'+q.key.replace(/\\W/g,'_');var wrap=el('div',{class:'q'+(q.section==='B'?' status':''),id:id});
  var t=el('div',{class:'qt',id:id+'-t',text:q.title});if(q.required)t.appendChild(el('span',{class:'req',text:' *','aria-hidden':'true'}));wrap.appendChild(t);
  if(q.help)wrap.appendChild(el('div',{class:'help',id:id+'-h',text:q.help}));
  var v=state.answers[q.key];
  if(q.type==='choice'||q.type==='attest'||q.type==='multi_choice'){
    var multi=q.type==='multi_choice';var g=el('div',{class:'opts',role:multi?'group':'radiogroup','aria-labelledby':id+'-t','aria-required':q.required?'true':'false'});
    q.choices.forEach(function(c){var i=el('input',{type:multi?'checkbox':'radio',name:q.key,value:c.code});
      if(multi?(v||[]).indexOf(c.code)>=0:v===c.code)i.checked=true;
      i.onchange=function(){if(multi){var cur=(state.answers[q.key]||[]).filter(function(x){return x!==c.code});if(i.checked)cur.push(c.code);state.answers[q.key]=cur}else state.answers[q.key]=c.code;
        if(q.key==='update_attention'){render()}};
      g.appendChild(el('label',{},[i,el('span',{text:c.label})]))});
    wrap.appendChild(g);
  }else{
    var inp=q.type==='long_text'?el('textarea',{name:q.key,'aria-labelledby':id+'-t'}):el('input',{type:q.type==='date'?'date':'text',name:q.key,'aria-labelledby':id+'-t',autocomplete:'off'});
    if(q.format==='time_hhmm')inp.setAttribute('placeholder','HH:MM');if(q.format==='local_datetime')inp.setAttribute('placeholder','YYYY-MM-DD HH:MM');if(q.format==='report_ref')inp.setAttribute('placeholder','DSV-BRA-YYYYMMDD-01');
    if(q.example)inp.setAttribute('placeholder','e.g. '+q.example);
    if(v)inp.value=v;inp.oninput=function(){state.answers[q.key]=inp.value};wrap.appendChild(inp);
  }
  wrap.appendChild(el('div',{class:'err',id:id+'-e',role:'alert'}));
  return wrap;
}
function validate(sec){
  var ok=true,first=null;
  qs(sec).forEach(function(q){var id='q-'+q.key.replace(/\\W/g,'_');var w=document.getElementById(id);var e=document.getElementById(id+'-e');var v=state.answers[q.key];var msg='';
    var empty=v===undefined||v===null||v===''||(Array.isArray(v)&&!v.length)||(typeof v==='string'&&!v.trim());
    if(q.required&&empty)msg='This answer is required.';
    else if(!empty&&q.format==='time_hhmm'&&!/^([01]\\d|2[0-3]):[0-5]\\d$/.test(v))msg='Use 24-hour HH:MM, or leave blank.';
    else if(!empty&&q.format==='local_datetime'&&!/^\\d{4}-\\d{2}-\\d{2} ([01]\\d|2[0-3]):[0-5]\\d$/.test(v))msg='Use YYYY-MM-DD HH:MM, or leave blank.';
    e.textContent=msg;w.classList.toggle('invalid',!!msg);if(msg){ok=false;if(!first)first=w}});
  if(sec==='C_flag'&&state.answers.has_issue==='no'){var bad=S.questions.filter(function(q){return q.section==='B'&&(state.answers[q.key]==='issue_found'||state.answers[q.key]==='not_checked')});
    if(bad.length&&!confirm('You marked '+bad.length+' check(s) as Issue found or Not checked. Choose "Yes" to record details. Continue with "No" anyway? (Managers will still see the issue.)')){ok=false}}
  if(!state.user){alert('Choose a synthetic demo user first.');ok=false}
  if(first)first.scrollIntoView({block:'center'});
  return ok;
}
function recompute(){var p=sectionPath(state.answers.submission_type,state.answers.has_issue);var cur=state.path[state.idx];state.path=p;state.idx=Math.max(0,p.indexOf(cur))}
function payload(){var keep={};var secs=state.path;S.questions.forEach(function(q){if(secs.indexOf(q.section)>=0&&visible(q)&&state.answers[q.key]!==undefined){var v=state.answers[q.key];keep[q.key]=Array.isArray(v)?JSON.stringify(v):v}});return keep}
function submit(btn){
  if(!state.submissionId)state.submissionId=uuid();
  btn.disabled=true;btn.textContent='Submitting…';
  var body=JSON.stringify({submissionId:state.submissionId,demoUser:state.user,answers:payload()});
  var tries=0;
  (function attempt(){tries++;fetch('/api/submit',{method:'POST',headers:{'content-type':'application/json'},body:body}).then(function(r){if(!r.ok)throw new Error('HTTP '+r.status);return r.json()}).then(done).catch(function(err){
    if(tries<3){setTimeout(attempt,800*tries);return}
    btn.disabled=false;btn.textContent='Retry submit';alert('Could not submit ('+err.message+'). Your answers are kept; press Retry. Retrying will not create a duplicate.');})})();
}
function done(r){
  app.innerHTML='';
  var s=el('section',{},[el('h2',{text:'Response submitted'}),el('p',{text:S.confirmation})]);
  s.appendChild(el('div',{class:'receipt'},[el('b',{text:'DEMO RECEIPT — synthetic, not an authenticated DSV submission'}),el('div',{text:'Record: '+(r.receiptId||'pending')+(r.duplicate?' (already received — no duplicate created)':'')}),el('div',{text:'Status: '+r.status+(r.alertsQueued?' · urgent alert routed':'')})]));
  (r.warnings||[]).forEach(function(w){s.appendChild(el('div',{class:'help',text:'Note for managers: '+w}))});
  var again=el('button',{type:'button',text:'Start another entry'});again.onclick=function(){state.answers={};state.path=['A'];state.idx=0;state.submissionId=null;render()};
  s.appendChild(again);app.appendChild(s);
}
fetch('/schema.json').then(function(r){return r.json()}).then(function(j){S=j;try{state.user=localStorage.getItem('demoUser')}catch(e){}
  return fetch('/api/suggest').then(function(r){return r.json()}).then(function(sug){S.suggest=sug;if(sug){state.answers.shift_start_date=sug.shift_start_date;state.answers.shift_type=sug.shift_type}render()})}).catch(function(){app.textContent='Could not load the form.'});
})();
`;

export const _internal = { formHtml, FORM_JS };
export { randomUUID };
