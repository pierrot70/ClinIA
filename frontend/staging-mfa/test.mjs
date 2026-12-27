import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdtempSync,unlinkSync,rmdirSync,readFileSync} from 'node:fs'
import {createApp} from './server.mjs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
const origin='https://test.invalid',admin='http://127.0.0.1:5187'
test('Staging only, device recognition and SMS lifecycle',async t=>{
 let time=Date.now(),sent=0
 const dir=mkdtempSync(join(tmpdir(),'clinia-')),path=join(dir,'settings.json')
 const provider=async(c,action,data)=>{
  if(action==='Verifications'){sent++;return {status:'pending',sid:'VE1'}}
  assert.equal(data.VerificationSid,'VE1')
  return {status:data.Code==='123456'?'approved':'pending',sid:'VE1'}
 }
 const servers=createApp({origin,path,provider,now:()=>time})
 t.after(()=>{servers.forEach(s=>s.close());try{unlinkSync(path)}finally{rmdirSync(dir)}})
 for(const s of servers){s.listen(0,'127.0.0.1');await once(s,'listening')}
 async function call(route,b={},local=false,cookie='',source=local?admin:origin){
  const host=new URL(local?admin:origin).host
  const {request}=await import('node:http')
  return new Promise((resolve,reject)=>{
   const req=request({host:'127.0.0.1',port:servers[+local].address().port,path:'/'+route,method:'POST',
    headers:{Host:host,Origin:source,Cookie:cookie,'Content-Type':'application/json'}},res=>{
    let s=''
    res.on('data',d=>s+=d)
    res.on('end',()=>resolve({status:res.statusCode,cookie:res.headers['set-cookie']?.[0],...JSON.parse(s||'{}')}))
   })
   req.on('error',reject);req.end(JSON.stringify(b))
  })
 }
 assert.equal((await call('send')).error,'unavailable')
 assert.equal((await call('pair')).status,403)
 assert.equal((await call('pair',{},true,'',origin)).status,403)
 const code=(await call('pair',{},true)).code
 const local={method:'local',code,remember:true}
 const first=await call('check',local)
 assert.match(first.cookie,/Max-Age=2592000; Secure; HttpOnly; SameSite=Strict/)
 assert.equal((await call('check',local)).error,'wrong')
 const browser=first.cookie.split(';')[0]
 assert.equal((await call('status',{},false,browser)).expires,first.expires)
 assert.equal((await call('status')).expires,0)
 await call('forget',{},false,browser)
 assert.equal((await call('status',{},false,browser)).expires,0)
 await call('configure',{account:'AC'+'a'.repeat(32),secret:'b'.repeat(32),service:'VA'+'a'.repeat(32),phone:'+15145550100'},true)
 assert.ok(!readFileSync(path,'utf8').includes('b'.repeat(32)))
 assert.equal((await call('status')).preset,undefined)
 assert.equal((await call('send')).error,'disabled')
 await call('arm',{},true)
 const challenge=(await call('send')).challenge
 assert.ok(challenge)
 assert.equal((await call('send')).error,'busy')
 const sms={method:'sms',challenge,code:'123456',remember:true}
 assert.equal((await call('check',{...sms,code:'000000'})).error,'wrong')
 const r=await call('check',sms)
 assert.ok(r.expires)
 assert.equal((await call('check',sms)).error,'wrong')
 time+=61000
 const next=(await call('send')).challenge
 assert.equal((await call('check',{...sms,challenge:next,remember:false})).expires,0)
 assert.equal((await call('send')).error,'disabled')
 assert.equal(sent,2)
 time+=30*86400000
 assert.equal((await call('status',{},false,r.cookie.split(';')[0])).expires,0)
})
