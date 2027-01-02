let cur=null;
async function loadStats(){
 const res=await fetch('/api/dataset/stats');
 if(!res.ok){document.getElementById('stats').textContent='Không tải được thống kê dataset.';return;}
 const s=await res.json();
 const g=s.byGrade||{};
 document.getElementById('stats').textContent=`Phiên bản ${s.version}: ${s.total} dòng — Lớp 3: ${g[3]||0}, Lớp 4: ${g[4]||0} (Toán ${s.bySubject['Toán']||0}, Tiếng Việt ${s.bySubject['Tiếng Việt']||0}).`;
}
async function next(){
 const grade=document.getElementById('grade').value;
 const sub=document.getElementById('subject').value;
 const lv=document.getElementById('level').value;
 const res=await fetch('/api/dataset/quiz?grade='+encodeURIComponent(grade)+'&subject='+encodeURIComponent(sub)+'&level='+encodeURIComponent(lv));
 if(!res.ok){
  const err=await res.json().catch(()=>({}));
  document.getElementById('result').textContent=err.error||'Không có câu hỏi phù hợp.';
  return;
 }
 cur=await res.json();
 document.getElementById('meta').textContent=`Lớp ${cur.grade} · ${cur.subject} · ${cur.topic} · ${cur.level} · ${cur.difficulty} · ${cur.id}`;
 document.getElementById('context').textContent=cur.context||'';
 document.getElementById('question').textContent=cur.question;
 document.getElementById('answer').value='';document.getElementById('result').textContent='';document.getElementById('explain').textContent='';
}
async function check(){
 if(!cur)return;
 const a=document.getElementById('answer').value;
 const res=await fetch('/api/dataset/check',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:cur.id,answer:a})});
 if(!res.ok){
  const err=await res.json().catch(()=>({}));
  document.getElementById('result').textContent=err.error||'Không kiểm tra được đáp án.';
  return;
 }
 const r=await res.json();
 document.getElementById('result').textContent=r.correct?'Đúng rồi, giỏi lắm!':('Chưa đúng. Đáp án: '+r.finalAnswer);
 document.getElementById('explain').textContent=r.explanation||'';
}
document.getElementById('next').onclick=next;document.getElementById('check').onclick=check;
loadStats();next();
