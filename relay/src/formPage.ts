/** Phone-friendly guard form served by the relay. Renders the shared schema; no framework, works on any phone browser. */
import { CONFIRMATION_MESSAGE, CHECK_STATUS_HELP, FORM_DESCRIPTION, FORM_SCHEMA_VERSION, FORM_TITLE, QUESTIONS, SECTIONS } from '../../src/core/form-schema';

const HOSTED_REVISION = 'shift-end-1';
const hostedQuestions = QUESTIONS.map((q) => q.key === 'submission_type' ? {
  ...q, choices: q.choices?.map((choice) => choice.code === 'start_checklist' ? { ...choice, label: 'End-of-shift checklist' } : choice),
} : q.key === 'issue_details' ? {
  ...q, title: 'What happened?', help: 'For each check shown here, note the location and what you found. If you could not complete a check, explain why here.',
} : q);
const hostedSections = SECTIONS.map((section) => section.id === 'B' ? { ...section, title: 'Shift checks' }
  : section.id === 'C' ? { ...section, title: 'Deficiency follow-up', description: undefined }
  : section.id === 'C_flag' ? { ...section, title: 'Any other issues to record?' }
  : section.id === 'D' ? { ...section, description: 'Add a note or follow-up to a shift. An update does not replace the required shift checklist.' }
  : section);

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export const formHtml = () => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(FORM_TITLE)}</title><link rel="stylesheet" href="/form.css"></head><body>
<main><header><div class="wm">DSV</div><h1>${esc(FORM_TITLE)}</h1><p class="desc">${esc(FORM_DESCRIPTION.replace('Complete the start-of-shift checklist for the shift you are reporting.', 'Submit this checklist before your shift ends.'))}</p></header>
<div class="urgent" role="note">URGENT ISSUE? Phone or radio your supervisor RIGHT NOW. This form is read later and is not an alarm.</div>
<div class="hp" aria-hidden="true"><label>Leave this empty <input id="website" name="website" tabindex="-1" autocomplete="off"></label></div>
<div id="app" aria-live="polite"><p>Loading…</p></div></main><script src="/form.js?v=${HOSTED_REVISION}"></script></body></html>`;

export const schemaJson = () => JSON.stringify({ version: FORM_SCHEMA_VERSION, sections: hostedSections, questions: hostedQuestions, statusHelp: CHECK_STATUS_HELP, confirmation: CONFIRMATION_MESSAGE.replace('Managers only see this form after they import the responses.', 'Your response has been sent to the reporting system.') });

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
.suggest{background:#e8eef8;border-left:4px solid var(--blue);padding:8px;font-size:14px;margin:6px 0}
.receipt{border:2px dashed #b58900;padding:12px;background:#fffbe6}.progress{font-size:13px;color:#333;margin-bottom:6px}
.hp{position:absolute;left:-9999px;height:0;overflow:hidden}.urgent{background:#fff;border:3px solid #a40000;color:#a40000;font-weight:800;padding:10px;border-radius:6px;margin-bottom:12px}
`;

export const FORM_JS = `
(function(){
'use strict';
var S, state={answers:{}, path:['A'], idx:0, submissionId:null};
var app=document.getElementById('app');
function el(t,a,c){var e=document.createElement(t);if(a)for(var k in a){if(k==='text')e.textContent=a[k];else e.setAttribute(k,a[k]);}(c||[]).forEach(function(x){if(x)e.appendChild(x)});return e}
function uuid(){return (crypto.randomUUID?crypto.randomUUID():'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,function(c){var r=Math.random()*16|0;return (c==='x'?r:(r&3|8)).toString(16)}))}
function flagged(){return S.questions.filter(function(q){return q.key.indexOf('check.')===0&&(state.answers[q.key]==='issue_found'||state.answers[q.key]==='not_checked')})}
function sectionPath(t,h){if(t==='shift_update')return['A','D','Z'];if(t==='correction')return['A','E','Z'];if(t==='start_checklist')return flagged().length?['A','B','C','Z']:h==='yes'?['A','B','C_flag','C','Z']:['A','B','C_flag','Z'];return['A']}
function visible(q){if(!q.showIf)return true;return q.showIf.in.indexOf(state.answers[q.showIf.key])>=0}
function qs(sec){var hasDeficiencies=sec==='C'&&flagged().length>0;return S.questions.filter(function(q){return q.section===sec&&visible(q)&&(!hasDeficiencies||['affected_checks','skipped_explanation'].indexOf(q.key)<0)})}
function render(){
  app.innerHTML='';
  var secId=state.path[state.idx];var sec=S.sections.filter(function(s){return s.id===secId})[0];
  app.appendChild(el('div',{class:'progress',text:'Step '+(state.idx+1)+' of '+state.path.length+(state.path.length===1?' (more steps follow)':'')}));
  var box=el('section',{'aria-labelledby':'h-'+secId},[el('h2',{id:'h-'+secId,text:sec.title})]);
  if(sec.description)box.appendChild(el('p',{class:'help',text:sec.description}));
  if(secId==='A'&&S.suggest){box.appendChild(el('div',{class:'suggest',text:'Suggested from the roster and the current time: '+label('shift_type',S.suggest.shift_type)+' that started '+S.suggest.shift_start_date+'. Change it if you are reporting a different shift.'}))}
  if(secId==='C'&&flagged().length){box.appendChild(el('p',{class:'suggest',text:'Follow-up for: '+flagged().map(function(q){return q.title}).join(', ')}))}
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
  if(first)first.scrollIntoView({block:'center'});
  return ok;
}
function recompute(){var cur=state.path[state.idx];if(cur==='B'&&!flagged().length){delete state.answers.has_issue;delete state.answers.affected_checks}var p=sectionPath(state.answers.submission_type,state.answers.has_issue);state.path=p;state.idx=Math.max(0,p.indexOf(cur))}
function payload(){var keep={};var secs=state.path;S.questions.forEach(function(q){if(secs.indexOf(q.section)>=0&&visible(q)&&state.answers[q.key]!==undefined){var v=state.answers[q.key];keep[q.key]=Array.isArray(v)?JSON.stringify(v):v}});var bad=flagged();if(state.answers.submission_type==='start_checklist'&&bad.length){keep.has_issue='yes';keep.affected_checks=JSON.stringify(bad.map(function(q){return q.key.slice(6)}));if(bad.some(function(q){return state.answers[q.key]==='not_checked'}))keep.skipped_explanation=keep.issue_details}return keep}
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
fetch('/schema.json?v=shift-end-1').then(function(r){return r.json()}).then(function(j){S=j;
  var d=new Date(),p=function(n){return (n<10?'0':'')+n};state.answers.shift_start_date=d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate());render()}).catch(function(){app.textContent='Could not load the form. Check your connection and reload.'});
})();
`;
