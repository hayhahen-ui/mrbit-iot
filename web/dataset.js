let cur=null;
async function loadStats(){const s=await(await fetch('/api/dataset/stats')).json();
 document.getElementById('stats').textContent=`Phiên bản ${s.version}: ${s.total} dòng — Toán ${s.bySubject['Toán']||0}, Tiếng Việt ${s.bySubject['Tiếng Việt']||0}.`;}
async function next(){const sub=document.getElementById('subject').value;
 const lv=document.getElementById('level').value;cur=await(await fetch('/api/dataset/quiz?subject='+encodeURIComponent(sub)+'&level='+encodeURIComponent(lv))).json();
 document.getElementById('meta').textContent=`${cur.subject} · ${cur.topic} · ${cur.level} · ${cur.difficulty} · ${cur.id}`;
 document.getElementById('context').textContent=cur.context||'';
 document.getElementById('question').textContent=cur.question;
 document.getElementById('answer').value='';document.getElementById('result').textContent='';document.getElementById('explain').textContent='';}
async function check(){if(!cur)return;const a=document.getElementById('answer').value;
 const r=await(await fetch('/api/dataset/check',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:cur.id,answer:a})})).json();
 document.getElementById('result').textContent=r.correct?'Đúng rồi, giỏi lắm!':('Chưa đúng. Đáp án: '+r.finalAnswer);
 document.getElementById('explain').textContent=r.explanation;}
document.getElementById('next').onclick=next;document.getElementById('check').onclick=check;
loadStats();next();
