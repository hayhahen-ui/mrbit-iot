'use strict';
const fs=require('fs');const path=require('path');
let rows=[];
try{rows=JSON.parse(fs.readFileSync(path.join(__dirname,'dataset-g3-v1.json'),'utf8'));}catch(_){rows=[];}
function stats(){const by={};for(const r of rows){const k=r.subject+'|'+r.topic;by[k]=(by[k]||0)+1;}
 return {total:rows.length,grade:3,version:'g3-v2',bySubject:Object.fromEntries([...new Set(rows.map(r=>r.subject))].map(s=>[s,rows.filter(r=>r.subject===s).length])),byTopic:by,byLevel:Object.fromEntries([...new Set(rows.map(r=>r.level||'chuan_sgk'))].map(s=>[s,rows.filter(r=>(r.level||'chuan_sgk')===s).length]))};}
function quiz(subject,topic,level){let pool=rows.filter(r=>(!subject||r.subject===subject)&&(!topic||r.topic===topic)&&(!level||r.level===level));
 if(!pool.length)return null;const r=pool[Math.floor(Math.random()*pool.length)];
 return {id:r.id,grade:r.grade,subject:r.subject,topic:r.topic,level:r.level||'chuan_sgk',difficulty:r.difficulty,context:r.context||'',question:r.question};}
function norm(s){return String(s||'').toLowerCase().replace(/\./g,'').replace(/\s+/g,' ').trim();}
function check(id,answer){const r=rows.find(x=>x.id===id);if(!r)return null;
 const ok=norm(answer)===norm(r.final_answer)||norm(r.final_answer).startsWith(norm(answer))&&norm(answer).length>0;
 return {correct:ok,finalAnswer:r.final_answer,explanation:r.answer_explanation};}
module.exports={stats,quiz,check,count:()=>rows.length};
