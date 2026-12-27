import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {once} from 'node:events'
import {writeFileSync,readFileSync,mkdtempSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {request} from 'node:http'
test('Staging SMS internal channel requires caller, pinned destination and matching login challenge',async t=>{
 const path=join(mkdtempSync(join(tmpdir(),'login-')),'settings.json')
 const phone='+15145550101',key='fictional'
 const preset={phone,account:'AC'+'a'.repeat(32),service:'VA'+'a'.repeat(32)}
 writeFileSync(path,JSON.stringify({devices:{},preset}))
 const gateway={key,phoneHash:createHash('sha256').update(phone).digest('hex')}
 const origin='https://test.invalid',admin='http://127.0.0.1:5187'
 let checks=0
 const {createApp}=await import('./server.mjs')
 const servers=createApp({path,origin,gateway,provider:async(c,action,data)=>{
   if(action==='Verifications'){assert.equal(data.To,phone);assert.equal(data.Locale,"fr");return {status:'pending',sid:'VE1'}}
   checks++
   return {status:'approved',sid:'VE1'}
 }})
 t.after(()=>servers.forEach(s=>s.close()))
 for(const s of servers){s.listen(0,'127.0.0.1');await once(s,'listening')}
 const call=(index,path,body={},auth='')=>new Promise((resolve,reject)=>{
   const base=index===1?admin:origin
   const r=request({host:'127.0.0.1',port:servers[index].address().port,method:'POST',path:'/'+path,
    headers:{Origin:base,Host:new URL(base).host,Authorization:auth,'Content-Type':'application/json'}},res=>{
     let raw='';res.on('data',c=>raw+=c);res.on('end',()=>resolve(res.statusCode===200?JSON.parse(raw):res.statusCode))
   })
   r.on('error',reject);r.end(JSON.stringify(body))
 })
 const secret='z'.repeat(32)
 assert.equal((await call(1,'configure',{secret:'x'})).error,'badToken')
 assert.ok((await call(1,'configure',{secret,phone:'+15145550102'})).phone)
 assert.equal((await call(1,'arm')).left,2)
 assert.equal(await call(0,'send'),403)
 assert.equal(await call(2,'send'),403)
 const login=(path,challenge)=>call(2,path,{challenge,code:'123456',locale:'fr-CA'},'Bearer '+key)
 assert.equal((await login('send','a')).sent,true)
 assert.equal((await login('check','b')).error,'wrong')
 assert.equal((await login('check','a')).approved,true)
 assert.equal((await login('check','a')).error,'wrong')
 assert.equal(checks,1)
 assert.equal(readFileSync(path,'utf8').includes(secret),false)
})

test('Verify locale for all nine UI languages and older clients',async()=>{
 const {smsRequest}=await import('./server.mjs')
 const phone='+15145550100'
 const expected={'fr-CA':'fr','en-CA':'en',es:'es','ko-KR':'ko',vi:'vi','no-NO':'nb',ja:'ja',zh:'zh',he:'he'}
 for(const [locale,Locale] of Object.entries(expected)){
  assert.deepEqual(smsRequest(phone,locale),{To:phone,Channel:'sms',Locale})
 }
 for(const unknown of [undefined,'invalid','__proto__',{}]){
  assert.deepEqual(smsRequest(phone,unknown),{To:phone,Channel:'sms'})
 }
})
