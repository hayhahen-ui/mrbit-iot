const http=require('http');
const port=process.env.PORT||8790;const fs=require('fs'),path=require('path');
const dict={'xin chào':'안녕하세요','cảm ơn':'감사합니다','안녕하세요':'Xin chào','감사합니다':'Cảm ơn'};
http.createServer((req,res)=>{
 const u=new URL(req.url,'http://x');
 if(u.pathname==='/healthz'){res.writeHead(200,{'Content-Type':'application/json'});return res.end(JSON.stringify({ok:true,service:'iot-voice-gw',ramMB:Math.round(process.memoryUsage().rss/1048576)}));}
 if(u.pathname==='/translate'){const t=(u.searchParams.get('text')||'').toLowerCase().trim();const out=dict[t]||null;res.writeHead(200,{'Content-Type':'application/json'});return res.end(JSON.stringify({in:t,out,note:out?'tu dien demo':'cho ASR/dich cloud'}));}
 if(u.pathname==='/'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});return res.end(fs.readFileSync(path.join(__dirname,'../web/index.html')));}res.writeHead(404);res.end('not found');
}).listen(port,'0.0.0.0',()=>console.log('iot-voice-gw',port));
