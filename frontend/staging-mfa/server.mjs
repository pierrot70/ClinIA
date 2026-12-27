import {createServer} from 'node:http'
import {existsSync,readFileSync,writeFileSync,renameSync} from 'node:fs'
import {randomBytes,createHash,randomInt} from 'node:crypto'
import {fileURLToPath} from 'node:url'

const digest=x=>createHash('sha256').update(x).digest('hex')
const token=()=>randomBytes(32).toString('hex')
const minute=60000
const ttl=30*86400*1000
const gatewayFile='/state/login.json'
const runtimeGateway=existsSync(gatewayFile)?JSON.parse(readFileSync(gatewayFile,'utf8')):null
const adminOrigin='http://127.0.0.1:5187'
const cookie='__Host-ClinIAStage'
const valid=c=>/^AC[0-9a-f]{32}$/i.test(c.account)&&/^VA[0-9a-f]{32}$/i.test(c.service)
 && /^[a-z0-9]{32}$/i.test(c.secret)&&/^\+1\d{10}$/.test(c.phone)

// Verify uses Bokmål (nb) for ClinIA's Norwegian locale.
const smsLocales = new Map([
 ['fr-CA','fr'],['en-CA','en'],['es','es'],['ko-KR','ko'],['vi','vi'],
 ['no-NO','nb'],['ja','ja'],['zh','zh'],['he','he']
])
export function smsRequest(phone,locale){
 const mapped=smsLocales.get(locale)
 return {To:phone,Channel:'sms',...(mapped?{Locale:mapped}:{})}
}

export async function verify(c,action,data){
 const r=await fetch('https://verify.twilio.com/v2/Services/'+c.service+'/'+action,{
  method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
  headers:{Authorization:'Basic '+Buffer.from(c.account+':'+c.secret).toString('base64')},
  body:new URLSearchParams(data)
 })
 if(action==='VerificationCheck'&&r.status===404)return {status:'expired'}
 if(!r.ok){
  const detail=await r.json().catch(()=>({}))
  if(action==='VerificationCheck' && detail.code===60202)return {status:'expired'}
  const err=Error('provider')
  if(Number.isInteger(detail.code))err.twilio=detail.code
  throw err
 }
 return r.json()
}

export function createApp({origin,path,provider=verify,now=Date.now,gateway=null}){
 let state={devices:{}}
 try{state=JSON.parse(readFileSync(path,'utf8'))}catch(e){if(e.code!=='ENOENT')throw e}
 function save(){
  const {config,preset}=state
  const source=config||preset
  const publicFields=source?{account:source.account,service:source.service,phone:source.phone}:undefined
  writeFileSync(path+'.tmp',JSON.stringify({devices:state.devices,last:state.last,preset:publicFields}),{mode:0o600})
  renameSync(path+'.tmp',path)
 }
 let sms,local,until=0,left=0,pending=false
 const assets=new Map(['index.html','app.js','style.css','labels.json'].map((file,i)=>
  [i?'/'+file:'/',[readFileSync(new URL(file,import.meta.url)),['text/html','text/javascript','text/css','application/json'][i]]]))
 function serve(admin,internal=false){
  const base=admin?adminOrigin:origin
  return createServer(async(req,res)=>{
   res.setHeader('Cache-Control','no-store')
   res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'")
   res.setHeader('X-Content-Type-Options','nosniff')
   res.setHeader('Referrer-Policy','no-referrer')
   const deny=()=>{res.writeHead(403);res.end()}
   if(internal){
    if(req.method!=='POST'||!['/send','/check'].includes(req.url)||req.headers.authorization!=='Bearer '+gateway.key)return deny()
   }else if(req.headers.host!==new URL(base).host)return deny()
   if(req.method==='GET'&&assets.has(req.url)){
    const [data,type]=assets.get(req.url)
    res.writeHead(200,{'Content-Type':type+'; charset=utf-8'});return res.end(data)
   }
   if(req.method!=='POST'||(!internal&&req.headers.origin!==base)||req.headers['content-type']!=='application/json')return deny()
   const reply=obj=>{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(obj))}
   const error=error=>reply({error})
   try{
    let raw=''
    for await(const part of req){raw+=part;if(raw.length>2048)return deny()}
    const b=JSON.parse(raw)
    const id=digest(req.headers.cookie?.match(/(?:^|; )__Host-ClinIAStage=([a-f0-9]{64})(?:;|$)/)?.[1]||'')
    const t=now()
    for(const [key,end] of Object.entries(state.devices))if(end<=t)delete state.devices[key]
    const c=state.config
    const info=()=>reply({linked:Boolean(gateway),preset:admin&&!state.config&&state.preset?{
      account:state.preset.account,service:state.preset.service,phone:state.preset.phone
    }:undefined,phone:state.config?'••• ••• '+state.config.phone.slice(-4):null,
      left:now()<until?left:0,expires:admin?0:state.devices[id]||0,origin})
    if(req.url==='/status')return info()
    if(pending)return error('busy')
    if(admin){
     switch(req.url){
      case '/configure':
       if(gateway){
        const preset=state.preset||state.config
        if(!preset)return error('invalid')
        for(const key of ['phone','account','service'])b[key]=preset[key]
        if(digest(b.phone)!==gateway.phoneHash)return error('badPhone')
       }
       if(!/^AC[0-9a-f]{32}$/i.test(b.account))return error('badAccount')
       if(!/^VA[0-9a-f]{32}$/i.test(b.service))return error('badService')
       if(typeof b.secret!=='string'||!/^[a-z0-9]{32}$/i.test(b.secret))return error('badToken')
       if(!valid(b))return error('badPhone')
       state={devices:{},last:state.last,preset:state.preset,config:{account:b.account,secret:b.secret,service:b.service,phone:b.phone}}
       sms=local=null;left=0;save();return info()
      case '/arm':
       if(!c)return error('unavailable')
       left=2;until=t+15*minute;return info()
      case '/reset':
       state={devices:{},preset:gateway?state.preset:undefined};sms=local=null;left=0;save();return info()
      case '/pair':{
       const code=String(randomInt(100000,1000000))
       local={hash:digest(code),end:t+5*minute,tries:5}
       return reply({code})
      }
      default:return deny()
     }
    }
    const setCookie=(value,age)=>res.setHeader('Set-Cookie',cookie+'='+value+'; Path=/; Max-Age='+age+'; Secure; HttpOnly; SameSite=Strict')
    switch(req.url){
     case '/forget':
      delete state.devices[id];save();setCookie('',0);return info()
     case '/send':{
      if(gateway&&!internal)return deny()
      if(internal&&(!c||digest(c.phone)!==gateway.phoneHash))return error('unavailable')
      if(!c)return error('unavailable')
      if(t>=until||left<1)return error('disabled')
      if(t-state.last<minute)return error('busy')
      left--;state.last=t;save()
      pending=true
      try{
       const r=await provider(c,'Verifications',smsRequest(c.phone,b.locale))
       if(r.status!=='pending'||!r.sid)return error('failed')
       const challenge=internal?b.challenge:token()
       sms={sid:r.sid,hash:digest(challenge),tries:5,end:t+10*minute}
       return reply(internal?{sent:true}:{challenge})
      }finally{pending=false}
     }
     case '/check':{
      const isSms=internal||b.method==='sms'
      if(gateway&&isSms&&!internal)return deny()
      const attempt=isSms?sms:b.method==='local'?local:null
      if(!attempt||attempt.end<=t||attempt.tries<=0||!/^\d{6}$/.test(b.code)||
        (isSms&&attempt.hash!==digest(String(b.challenge))))return error('wrong')
      attempt.tries--
      if(isSms){
       pending=true
       try{
        const r=await provider(c,'VerificationCheck',{VerificationSid:attempt.sid,Code:b.code})
        if(r.status!=='approved'||r.sid!==attempt.sid||attempt.end<=now())return error('wrong')
        sms=null
        if(internal)return reply({approved:true})
       }finally{pending=false}
      }else{
       if(attempt.hash!==digest(String(b.code)))return error('wrong')
       local=null
      }
      if(b.remember===true){
       const key=token(),expires=t+ttl
       delete state.devices[id];state.devices[digest(key)]=expires;save()
       setCookie(key,ttl/1000);return reply({expires})
      }
      return reply({expires:0})
     }
     default:return deny()
    }
   }catch(e){return reply({error:'failed',twilio:e.twilio})}
  })
 }
 return [serve(false),serve(true),...(gateway?[serve(false,true)]:[])]
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
 const [page,settings,login]=createApp({gateway:runtimeGateway,origin:process.env.STAGE_ORIGIN,path:'/state/settings.json'})
 page.listen(5186)
 settings.listen(5187)
 login?.listen(5188)
}
