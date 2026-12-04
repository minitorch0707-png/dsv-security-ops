/** Phone-friendly guard form served by the relay. Renders the shared schema; no framework, works on any phone browser. */
import { CONFIRMATION_MESSAGE, CHECK_STATUS_HELP, FORM_DESCRIPTION, FORM_SCHEMA_VERSION, FORM_TITLE, QUESTIONS, SECTIONS } from '../../src/core/form-schema';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export const formHtml = () => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(FORM_TITLE)}</title><link rel="stylesheet" href="/form.css"></head><body>
<main><header><div class="wm">DSV</div><h1>${esc(FORM_TITLE)}</h1><p class="desc">${esc(FORM_DESCRIPTION)}</p></header>
<div class="urgent" role="note">URGENT ISSUE? Phone or radio your supervisor RIGHT NOW. This form is read later and is not an alarm.</div>
<div class="hp" aria-hidden="true"><label>Leave this empty <input id="website" name="website" tabindex="-1" autocomplete="off"></label></div>
<div id="app" aria-live="polite"><p>Loading…</p></div></main><script src="/form.js?v=${esc(FORM_SCHEMA_VERSION)}"></script></body></html>`;

export const schemaJson = () => JSON.stringify({ version: FORM_SCHEMA_VERSION, sections: SECTIONS, questions: QUESTIONS, statusHelp: CHECK_STATUS_HELP, confirmation: CONFIRMATION_MESSAGE });

export const FORM_CSS = `
:root{--blue:#0B2967;--ink:#111;--line:#c9ced6;--bg:#f4f6f9;--err:#a40000}
*{box-sizing:border-box}body{margin:0;font:16px/1.45 -apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:var(--ink);background:var(--bg)}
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
.suggest{background:#e8eef8;border-left:4px solid var(--blue);padding:8px;font-size:14px;margin:6px 0}ul.suggest{padding-left:28px}
.receipt{border:2px dashed #b58900;padding:12px;background:#fffbe6}.progress{font-size:13px;color:#333;margin-bottom:6px}
.hp{position:absolute;left:-9999px;height:0;overflow:hidden}.urgent{background:#fff;border:3px solid #a40000;color:#a40000;font-weight:800;padding:10px;border-radius:6px;margin-bottom:12px}
`;

export const FORM_JS = `
(function(){
'use strict';
var S, state={answers:{}, path:['A'], idx:0, submissionId:null};
var FORMV='${FORM_SCHEMA_VERSION}';
var app=document.getElementById('app');
function el(t,a,c){var e=document.createElement(t);if(a)for(var k in a){if(k==='text')e.textContent=a[k];else e.setAttribute(k,a[k]);}(c||[]).forEach(function(x){if(x)e.appendChild(x)});return e}
function uuid(){return (crypto.randomUUID?crypto.randomUUID():'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,function(c){var r=Math.random()*16|0;return (c==='x'?r:(r&3|8)).toString(16)}))}
function flagged(){return S.questions.filter(function(q){return q.key.indexOf('check.')===0&&(state.answers[q.key]==='issue_found'||state.answers[q.key]==='not_checked')})}
function sectionPath(t){if(t==='shift_update')return['A','D','Z'];if(t==='correction')return['A','E','Z'];if(t==='start_checklist')return flagged().length?['A','B','F','Z']:['A','B','Z'];return['A']}
function visible(q){if(!q.showIf)return true;return q.showIf.in.indexOf(state.answers[q.showIf.key])>=0}
function qs(sec){return S.questions.filter(function(q){return q.section===sec&&visible(q)})}
function all(sec){return S.questions.filter(function(q){return q.section===sec})}
function qid(k){return 'q-'+k.replace(/\\W/g,'_')}
function render(){
  app.innerHTML='';
  var secId=state.path[state.idx];var sec=S.sections.filter(function(s){return s.id===secId})[0];
  app.appendChild(el('div',{class:'progress',text:'Step '+(state.idx+1)+' of '+state.path.length+(state.path.length===1?' (more steps follow)':'')}));
  var box=el('section',{'aria-labelledby':'h-'+secId},[el('h2',{id:'h-'+secId,text:sec.title})]);
  if(sec.description)box.appendChild(el('p',{class:'help',text:sec.description}));
  if(secId==='A'&&S.suggest){box.appendChild(el('div',{class:'suggest',text:'Suggested from the roster and the current time: '+label('shift_type',S.suggest.shift_type)+' that started '+S.suggest.shift_start_date+'. Change it if you are reporting a different shift.'}))}
  if(secId==='F'){var ul=el('ul',{class:'suggest'});flagged().forEach(function(q){var k=q.key.slice(6);var sv=state.answers['sev.'+k];ul.appendChild(el('li',{text:q.title+(sv?' — '+label('sev.'+k,sv):'')+(state.answers['note.'+k]?': '+state.answers['note.'+k]:'')}))});box.appendChild(el('p',{class:'help',text:'You reported:'}));box.appendChild(ul)}
  all(secId).forEach(function(q){var w=renderQ(q);if(!visible(q))w.style.display='none';box.appendChild(w)});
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
  var id='q-'+q.key.replace(/\\W/g,'_');var wrap=el('div',{class:'q'+(q.key.indexOf('check.')===0?' status':q.showIf?' followup':''),id:id});
  var t=el('div',{class:'qt',id:id+'-t',text:q.title});if(q.required)t.appendChild(el('span',{class:'req',text:' *','aria-hidden':'true'}));wrap.appendChild(t);
  if(q.help)wrap.appendChild(el('div',{class:'help',id:id+'-h',text:q.help}));
  var v=state.answers[q.key];
  if(q.type==='choice'||q.type==='attest'||q.type==='multi_choice'){
    var multi=q.type==='multi_choice';var g=el('div',{class:'opts',role:multi?'group':'radiogroup','aria-labelledby':id+'-t','aria-required':q.required?'true':'false'});
    q.choices.forEach(function(c){var i=el('input',{type:multi?'checkbox':'radio',name:q.key,value:c.code});
      if(multi?(v||[]).indexOf(c.code)>=0:v===c.code)i.checked=true;
      i.onchange=function(){if(multi){var cur=(state.answers[q.key]||[]).filter(function(x){return x!==c.code});if(i.checked)cur.push(c.code);state.answers[q.key]=cur}else state.answers[q.key]=c.code;
        if(q.key==='update_attention'){render();return}
        S.questions.forEach(function(d){if(d.showIf&&d.showIf.key===q.key){var w=document.getElementById(qid(d.key));if(w){var on=visible(d);w.style.display=on?'':'none';if(on){var t=w.querySelector('textarea,input');if(t)t.focus()}}}});
        recompute();var pr=app.querySelector('.progress');if(pr)pr.textContent='Step '+(state.idx+1)+' of '+state.path.length};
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
  if(first)first.scrollIntoView({block:'center'});
  return ok;
}
function recompute(){var p=sectionPath(state.answers.submission_type);var cur=state.path[state.idx];state.path=p;state.idx=Math.max(0,p.indexOf(cur))}
function payload(){var keep={};var secs=state.path;S.questions.forEach(function(q){if(secs.indexOf(q.section)>=0&&visible(q)&&state.answers[q.key]!==undefined){var v=state.answers[q.key];keep[q.key]=Array.isArray(v)?JSON.stringify(v):v}});return keep}
function submit(btn){
  if(!state.submissionId)state.submissionId=uuid();
  btn.disabled=true;btn.textContent='Submitting…';
  var hp=document.getElementById('website');var body=JSON.stringify({submissionId:state.submissionId,website:hp?hp.value:'',answers:payload()});
  var tries=0;
  (function attempt(){tries++;fetch('/api/submit',{method:'POST',headers:{'content-type':'application/json'},body:body}).then(function(r){if(!r.ok)throw new Error('HTTP '+r.status);return r.json()}).then(done).catch(function(err){
    if(tries<3){setTimeout(attempt,800*tries);return}
    btn.disabled=false;btn.textContent='Retry submit';alert('Could not submit ('+err.message+'). Your answers are kept; press Retry. Retrying will not create a duplicate.');})})();
}
function done(r){
  app.innerHTML='';
  var s=el('section',{},[el('h2',{text:'Response submitted'}),el('p',{text:S.confirmation})]);
  s.appendChild(el('div',{class:'receipt'},[el('b',{text:'Received'}),el('div',{text:'Reference: '+(r.reference||'pending')+(r.duplicate?' (already received — no duplicate created)':'')}),el('div',{text:'If anything urgent was found, phone or radio your supervisor now.'})]));
  var again=el('button',{type:'button',text:'Start another entry'});again.onclick=function(){state.answers={};state.path=['A'];state.idx=0;state.submissionId=null;render()};
  s.appendChild(again);app.appendChild(s);
}
fetch('/schema.json?v='+encodeURIComponent(FORMV)).then(function(r){return r.json()}).then(function(j){S=j;
  var d=new Date(),p=function(n){return (n<10?'0':'')+n};state.answers.shift_start_date=d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate());render()}).catch(function(){app.textContent='Could not load the form. Check your connection and reload.'});
})();
`;
