const $=selector=>document.querySelector(selector)
const view=$('#view'),alertBox=$('[role=alert]')
const settings='http://127.0.0.1:5187'
const admin=location.origin===settings
const l=await fetch('/labels.json').then(r=>r.json())
let state,challenge,working=false
const button=(key,secondary=false)=>'<button type="button" id="'+key+'" class="'+(secondary?'secondary':'')+'">'+l[key]+'</button>'
const title=key=>'<h1>'+l[key]+'</h1>'
const note=key=>'<aside>'+l[key]+'</aside>'
const link=(href,key)=>'<a class="secondary" href="'+href+'" target="_blank" rel="noopener">'+l[key]+'</a>'
async function api(action,data={}){
 const r=await fetch('/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})
 const result=await r.json()
 if(result.error)throw Object.assign(Error(result.error),{twilio:result.twilio})
 return result
}
async function run(fn){
 if(working)return
 working=true
 alertBox.textContent=''
 const old=view.querySelectorAll('button')
 old.forEach(b=>b.disabled=true)
 try{await fn()}catch(e){
  alertBox.textContent=(l[e.message]||l.failed)+(e.twilio?' (Twilio '+e.twilio+')':'')
  if(e.message==='wrong')$('#code')?.select()
  if(!view.childElementCount)view.innerHTML=button('again')
 }finally{working=false;old.forEach(b=>b.disabled=false)}
}
function config(){
 const field=(name,label,type='text')=>'<label>'+label+'<input type="'+type+'" name="'+name+'" autocomplete="off" required></label>'
 if(state.linked){
  const suffix=state.phone||state.preset?.phone.slice(-4)
  view.innerHTML=title('setup')+note('note')+'<p>'+l.linked+' '+suffix+'</p>'+
   (state.phone?note('activated')+button('arm')+'<p>'+l.armed+' · '+state.left+'</p>'+
    link('http://localhost:5174/login','loginEntry')+button('resetLogin',true):
    '<form autocomplete="off">'+field('secret',l.tokenLabel,'password')+'<button>'+l.save+'</button></form>')
  return
 }
 view.innerHTML=title('setup')+link(state.origin,'entry')+button('pair',true)+'<output aria-live="polite"></output>'+
 (state.phone?'<strong>'+state.phone+'</strong>'+button('arm')+'<p>'+l.armed+' · '+state.left+'</p>':'')+
 '<details '+(state.phone?'':'open')+'><summary>'+l.configure+'</summary>'+note('note')+
 '<form autocomplete="off">'+field('account','Account SID')+field('secret','Auth Token','password')+
 field('service','Verify Service SID')+field('phone',l.phone,'tel')+'<button>'+l.save+'</button></form></details>'+button('reset',true)
 if(state.preset){
  for(const key of ['phone','account','service'])view.querySelector('[name="'+key+'"]').value=state.preset[key]
 }
}
function success(known=false){
 view.innerHTML=title(known?'known':'ok')+(state.expires?'<p>'+l.trusted+' '+new Date(state.expires).toLocaleString('fr-CA')+'</p>'+button('forget',true):note('once'))+button('again')
}
async function home(){
 state=await api('status')
 if(admin)return config()
 if(state.linked){view.innerHTML=title('title')+note('demoOnly');return}
 if(state.expires)return success(true)
 view.innerHTML=title('ask')+note('intro')+(state.phone?'<p>'+l.target+'</p><strong>'+state.phone+'</strong>'+
 (state.left?button('send'):note('disabled')):'<p>'+l.unavailable+'</p>')+button('local',true)+'<p>'+l.settings+' · '+settings+'</p>'
}
function codeScreen(){
 view.innerHTML=title('title')+note(challenge?'smsOnly':'localOnly')+'<p>'+(challenge?l.smsHelp+' '+state.phone:l.localHelp+' '+settings)+'</p>'+
 '<form><label for="code">'+l.code+'</label><input id="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required>'+
 '<label><input id="remember" type="checkbox">'+l.remember+'</label>'+note('warning')+
 '<button>'+l.continue+'</button></form>'+(challenge?button('resend',true):'')+button('back',true)
 $('#code').focus()
}
view.onclick=e=>{
 const action=e.target.id
 if(!action||e.target.tagName!=='BUTTON')return
 run(async()=>{
  switch(action){
   case 'arm':state=await api('arm');return config()
   case 'resetLogin':if(confirm(l.resetConfirm)){state=await api('reset');config()}return
   case 'reset':if(confirm(l.confirm)){state=await api('reset');config()}return
   case 'pair':{
    const output=$('output')
    output.textContent=(await api('pair')).code
    setTimeout(()=>{output.textContent=''},300000)
    return
   }
   case 'send':case 'resend':
    challenge=(await api('send')).challenge;return codeScreen()
   case 'local':challenge=null;return codeScreen()
   case 'forget':await api('forget');return home()
   default:return home()
  }
 })
}
view.onsubmit=e=>{
 e.preventDefault()
 run(async()=>{
  if(admin){
   const body=Object.fromEntries(new FormData(e.target))
   for(const key in body)body[key]=body[key].trim()
   if(body.phone)body.phone=body.phone.replace(/[ ()-]/g,'')
   state=await api('configure',body)
   config();if(!state.linked)$('output').textContent=l.saved;return
  }
  state=await api('check',{method:challenge?'sms':'local',challenge,code:$('#code').value,remember:$('#remember').checked})
  success()
 })
}
window.addEventListener('pageshow',e=>{if(e.persisted)run(home)})
run(home)
