(function(){
const API='https://farmfresh-api.nishanthgangadhari666.workers.dev';
const p=location.pathname;const role=p.indexOf('/delivery/')>=0?'Delivery Partner':p.indexOf('/farmer/')>=0?'Farmer / Seller':p.indexOf('/admin/')>=0?'Admin':'Customer';
const style=document.createElement('style');
style.textContent='#ff-help-launch{position:relative;display:inline-flex;vertical-align:middle;align-items:center;justify-content:center;width:25px;height:25px;min-width:25px;min-height:25px;padding:0;margin:0 0 0 7px;flex:0 0 25px;border-radius:50%;background:#176b3a;color:#fff;border:1px solid #fff;box-shadow:0 2px 6px #0002;font-size:14px;line-height:22px;font-weight:bold;cursor:pointer}#ff-help-menu{display:none;position:fixed;right:8px;top:8px;z-index:2147483002;background:#fff;border:1px solid #d5e2d7;border-radius:13px;box-shadow:0 5px 20px #0003;padding:8px;min-width:180px}#ff-help-menu.open{display:block}#ff-help-menu button,#ff-help-menu a{display:block;width:100%;box-sizing:border-box;text-align:left;padding:12px;border:0;border-radius:8px;background:#fff;color:#174d30;text-decoration:none;font-weight:bold;font-size:14px}#ff-help-menu button:active,#ff-help-menu a:active{background:#e8f3ea}#ff-ai-box{display:none;position:fixed;right:12px;bottom:72px;z-index:2147483001;width:min(360px,calc(100vw - 24px));height:min(500px,calc(100dvh - 100px));background:white;border:1px solid #ccc;border-radius:15px;box-shadow:0 6px 25px #0004;flex-direction:column;font:14px Arial;color:#183b28}#ff-ai-box.open{display:flex}#ff-ai-head{background:#176b3a;color:white;padding:12px;font-weight:bold;display:flex;justify-content:space-between}#ff-ai-head button{background:none;color:white;border:0;font-size:22px}#ff-ai-head .ff-ai-email{font-size:12px;color:#fff;text-decoration:underline;margin-left:auto;margin-right:10px;white-space:nowrap}#ff-ai-log{padding:10px;overflow:auto;flex:1;background:#f7faf6}.ff-ai-msg{padding:9px 11px;margin:7px 0;border-radius:10px;white-space:pre-wrap;overflow-wrap:anywhere;max-width:90%}.ff-ai-bot{background:#e7f2e8}.ff-ai-user{background:#dcecff;margin-left:auto}#ff-ai-form{display:flex;padding:9px;gap:6px;border-top:1px solid #ddd}#ff-ai-input{min-width:0;flex:1;padding:10px;border:1px solid #ccc;border-radius:8px}#ff-ai-form button{background:#176b3a;color:white;border:0;border-radius:8px;padding:0 12px}#ff-ai-foot{font-size:11px;padding:8px;color:#555}';
document.head.appendChild(style);
const launch=document.createElement('button');launch.id='ff-help-launch';launch.textContent='?';launch.type='button';launch.setAttribute('aria-label','Help and Support');
const menu=document.createElement('div');menu.id='ff-help-menu';
const aiChoice=document.createElement('button');aiChoice.type='button';aiChoice.textContent='🤖 AI Chat';
const emailChoice=document.createElement('a');emailChoice.href='mailto:farmfreshcontactsupport@gmail.com?subject=FarmFresh%20Support';emailChoice.textContent='✉️ Email Support';
menu.append(aiChoice,emailChoice);
const box=document.createElement('section');box.id='ff-ai-box';
const head=document.createElement('div');head.id='ff-ai-head';head.append('🤖 FarmFresh AI Support');const topEmail=document.createElement('a');topEmail.className='ff-ai-email';topEmail.href='mailto:farmfreshcontactsupport@gmail.com?subject=FarmFresh%20Support';topEmail.textContent='✉️ Email Support';head.appendChild(topEmail);const close=document.createElement('button');close.textContent='×';close.type='button';head.appendChild(close);
const log=document.createElement('div');log.id='ff-ai-log';
const form=document.createElement('form');form.id='ff-ai-form';const input=document.createElement('input');input.id='ff-ai-input';input.placeholder='మీ సమస్యను రాయండి…';input.maxLength=1200;input.required=true;const send=document.createElement('button');send.textContent='Send';form.append(input,send);
const foot=document.createElement('div');foot.id='ff-ai-foot';foot.textContent='AI పరిష్కరించలేకపోతే farmfreshcontactsupport@gmail.com కు Email చేయండి. Payment / refund వంటి విషయాలను Admin పరిశీలించాలి.';
box.append(head,log,form,foot);
function mountHelpButton(){
 let target=null;
 if(role==='Customer') target=document.querySelector('#page-profile .ff-profile-heading');
 else if(role==='Delivery Partner') target=document.querySelector('#view-profile');
 else if(role==='Farmer / Seller') target=document.querySelector('#profile .profile-actions')||document.querySelector('#profile');
 else if(role==='Admin') target=document.querySelector('#dashboard .dashboard-head');
 if(target){if(launch.parentElement!==target)target.appendChild(launch);}
 else if(!launch.isConnected)document.body.appendChild(launch);
}
mountHelpButton();
if(typeof MutationObserver!=='undefined'){const mo=new MutationObserver(mountHelpButton);mo.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['class','style']});}
document.body.append(menu,box);
function displayText(value,depth){depth=depth||0;if(depth>6)return 'AI సమాధానాన్ని చదవలేకపోయింది. దయచేసి Email Support‌ను సంప్రదించండి.';if(typeof value==='string'){const t=value.trim();if(!t)return 'AI నుంచి సమాధానం రాలేదు. మళ్లీ ప్రయత్నించండి.';if((t[0]==='{'&&t[t.length-1]==='}')||(t[0]==='['&&t[t.length-1]===']')){try{return displayText(JSON.parse(t),depth+1);}catch(_){}}return t;}if(value==null)return 'AI నుంచి సమాధానం రాలేదు. మళ్లీ ప్రయత్నించండి.';if(Array.isArray(value)){for(const item of value){const found=displayText(item,depth+1);if(found&&found!=='[object Object]')return found;}return 'AI సమాధానాన్ని చదవలేకపోయింది. దయచేసి Email Support‌ను సంప్రదించండి.';}if(typeof value==='object'){for(const k of ['reply','message','response','output_text','text','content','result','data','answer','choices']){if(value[k]!==undefined&&value[k]!==value){const found=displayText(value[k],depth+1);if(found&&found!=='[object Object]')return found;}}for(const v of Object.values(value)){if(v&&typeof v==='object'){const found=displayText(v,depth+1);if(found&&found!=='[object Object]')return found;}}return 'AI సమాధానాన్ని చదవలేకపోయింది. దయచేసి Email Support‌ను సంప్రదించండి.';}return String(value);}function add(t,who){const d=document.createElement('div');d.className='ff-ai-msg '+(who==='user'?'ff-ai-user':'ff-ai-bot');d.textContent=displayText(t);log.appendChild(d);log.scrollTop=log.scrollHeight;}
add('నమస్కారం! మీ సమస్యను తెలుగులో లేదా English / Hindiలో వివరించండి.','bot');
launch.onclick=()=>{const r=launch.getBoundingClientRect();menu.style.top=(r.bottom+6)+'px';menu.style.right=Math.max(8,(window.innerWidth-r.right))+'px';menu.style.bottom='auto';menu.classList.toggle('open');};
aiChoice.onclick=()=>{menu.classList.remove('open');box.classList.add('open');};
close.onclick=()=>box.classList.remove('open');
document.addEventListener('click',e=>{if(!menu.contains(e.target)&&e.target!==launch)menu.classList.remove('open');});
form.onsubmit=async function(e){e.preventDefault();const message=input.value.trim();if(!message)return;add(message,'user');input.value='';send.disabled=true;send.textContent='…';try{const r=await fetch(API+'/support/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({role:role,message:message})});const d=await r.json();if(!r.ok||!d.success)throw Error(d.error||'AI unavailable');add(d.reply??d.data??d.message??d,'bot');if(d.escalate)add('ఈ సమస్యను Support Team పరిశీలించాలి. దయచేసి screenshot‌తో farmfreshcontactsupport@gmail.com కు email చేయండి.','bot');}catch(err){add('AI Support ప్రస్తుతం అందుబాటులో లేదు. దయచేసి farmfreshcontactsupport@gmail.com కు email చేయండి.','bot');}finally{send.disabled=false;send.textContent='Send';}};
})();

// Customer home tracking popup guard: only genuinely new orders and newly-delivered transitions may reopen it.
(function(){
 if(window.__ffCustomerPopupGuardInstalled)return;
 window.__ffCustomerPopupGuardInstalled=true;
 const originalOpen=window.openFarmFreshHomeTracking;
 if(typeof originalOpen!=="function")return;
 const normalizeStatus=o=>String(o&&o.status||"placed").toLowerCase().replace(/[ -]+/g,"_");
 const isDelivered=o=>!!(o&&o.deliveredAt)||normalizeStatus(o)==="delivered";
 const isCancelled=o=>normalizeStatus(o)==="cancelled"||String(o&&o.cancellationRequest&&o.cancellationRequest.status||"").toLowerCase()==="accepted";
 const stateKey=()=>{let mobile="guest";try{const u=JSON.parse(localStorage.getItem("farmfreshUser")||"null");if(u&&u.mobile)mobile=String(u.mobile)}catch(_){}return "farmfreshCustomerPopupState_v1_"+mobile;};
 const readState=()=>{try{const v=JSON.parse(localStorage.getItem(stateKey())||"{}");return v&&typeof v==="object"&&!Array.isArray(v)?v:{}}catch(_){return {}}};
 const writeState=s=>{try{const entries=Object.entries(s).slice(-500);localStorage.setItem(stateKey(),JSON.stringify(Object.fromEntries(entries)))}catch(e){console.warn("FarmFresh popup state save failed:",e)}};
 window.openFarmFreshHomeTracking=function(orders){
  const list=Array.isArray(orders)?orders.filter(o=>o&&o.id):[];
  if(!list.length)return;
  let state=readState();
  const hasState=Object.keys(state).length>0;
  const explicitId=String(window.__ffCustomerNewOrderPopupId||"");
  if(explicitId){
   const fresh=list.find(o=>String(o.id)===explicitId);
   if(fresh){
    state[explicitId]=normalizeStatus(fresh);
    writeState(state);
    return originalOpen.call(this,[fresh]);
   }
  }
  if(!hasState){
   for(const o of list)state[String(o.id)]=normalizeStatus(o);
   writeState(state);
   return;
  }
  const eligible=[];
  for(const o of list){
   const id=String(o.id),now=normalizeStatus(o),before=state[id];
   if(before===undefined&&!isCancelled(o)&&!isDelivered(o))eligible.push(o);
   else if(before!==undefined&&!isDelivered({status:before})&&isDelivered(o))eligible.push(o);
   state[id]=now;
  }
  writeState(state);
  if(!eligible.length)return;
  const delivered=eligible.filter(isDelivered);
  const chosen=delivered.length?delivered:eligible.sort((a,b)=>new Date(b.createdAt||0)-new Date(a.createdAt||0)).slice(0,1);
  return originalOpen.call(this,chosen);
 };
 const originalPlace=window.placeOrder;
 if(typeof originalPlace==="function"){
  window.placeOrder=async function(){
   const previous=window.__ffCustomerNewOrderPopupId;
   window.__ffCustomerNewOrderPopupId="__pending__";
   try{return await originalPlace.apply(this,arguments)}
   finally{window.__ffCustomerNewOrderPopupId=previous||"";}
  };
  // The newly-created order is passed first to openFarmFreshHomeTracking by placeOrder().
  const guardedOpen=window.openFarmFreshHomeTracking;
  window.openFarmFreshHomeTracking=function(orders){
   const list=Array.isArray(orders)?orders:[];
   if(window.__ffCustomerNewOrderPopupId==="__pending__"&&list.length&&list[0]&&list[0].id){
    window.__ffCustomerNewOrderPopupId=String(list[0].id);
   }
   return guardedOpen.call(this,orders);
  };
 }
})();
