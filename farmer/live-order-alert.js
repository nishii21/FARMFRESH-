(function(){
"use strict";
if(window.__ffFarmerLiveOrderAlerts)return;
window.__ffFarmerLiveOrderAlerts=true;
const API="https://farmfresh-api.nishanthgangadhari666.workers.dev";
let knownIds=null,lastSnapshot="",checking=false,audio=null;
const SEEN_KEY="farmfreshFarmerAlertSeenOrders";
function loadSeen(){try{return new Set(JSON.parse(localStorage.getItem(SEEN_KEY)||"[]").map(String));}catch(e){return new Set();}}
function saveSeen(ids){try{localStorage.setItem(SEEN_KEY,JSON.stringify([...ids].slice(-150)));}catch(e){}}
function getToken(){try{return localStorage.getItem("farmfreshFarmerSession")||""}catch(e){return""}}
function safe(v){return String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
function unlockSound(){try{const C=window.AudioContext||window.webkitAudioContext;if(!C)return;if(!audio)audio=new C();if(audio.state==="suspended")audio.resume().catch(()=>{});}catch(e){}}
document.addEventListener("pointerdown",unlockSound,{once:true,passive:true});
document.addEventListener("keydown",unlockSound,{once:true});
function playSound(){
 try{if(audio&&audio.state==="running"){const now=audio.currentTime;[880,660,880].forEach((hz,i)=>{const osc=audio.createOscillator(),gain=audio.createGain(),t=now+i*.2;osc.type="sine";osc.frequency.setValueAtTime(hz,t);gain.gain.setValueAtTime(.0001,t);gain.gain.exponentialRampToValueAtTime(.2,t+.025);gain.gain.exponentialRampToValueAtTime(.0001,t+.17);osc.connect(gain);gain.connect(audio.destination);osc.start(t);osc.stop(t+.18);});}}catch(e){}
 try{if(navigator.vibrate)navigator.vibrate([180,90,180]);}catch(e){}
}
function showOrder(order){
 let layer=document.getElementById("ffFarmerNewOrderPopup");
 if(!layer){
  const style=document.createElement("style");
  style.textContent="#ffFarmerNewOrderPopup{position:fixed;inset:0;z-index:101000;background:rgba(10,30,17,.65);display:flex;align-items:center;justify-content:center;padding:18px}#ffFarmerNewOrderPopup .ff-new-order-card{width:min(100%,390px);background:#fff;border-radius:20px;padding:22px;box-shadow:0 18px 55px rgba(0,0,0,.28);color:#173b25}#ffFarmerNewOrderPopup h2{margin:8px 0 12px;color:#176b3a;font-size:22px}#ffFarmerNewOrderPopup p{line-height:1.5;margin:8px 0}#ffFarmerNewOrderPopup .ff-actions{display:flex;gap:10px;margin-top:18px}#ffFarmerNewOrderPopup button{flex:1;border:0;border-radius:11px;padding:13px;background:#176b3a;color:#fff;font-weight:700;font-size:15px}#ffFarmerNewOrderPopup button.ff-later{background:#edf3ed;color:#24432e}";
  document.head.appendChild(style);layer=document.createElement("div");layer.id="ffFarmerNewOrderPopup";layer.setAttribute("role","alertdialog");layer.setAttribute("aria-modal","true");document.body.appendChild(layer);
 }
 const itemText=(Array.isArray(order.items)?order.items:[]).map(x=>safe(x.name||"Product")+" × "+safe(x.quantity||1)).join(", ");
 layer.innerHTML="<section class='ff-new-order-card'><div style='font-size:38px'>🔔</div><h2>కొత్త ఆర్డర్ ఆటోమేటిక్‌గా Accepted అయింది!</h2><p>ఇప్పుడు Accepted / To Pack లోకి వెళ్లి Packed చేయండి.</p><p><b>Order #"+safe(order.id)+"</b></p><p>Customer: "+safe(order.customerName||"Customer")+"</p><p>Items: "+(itemText||"వివరాలు లేవు")+"</p><p><b>Order Amount: ₹"+Number(order.total||0).toFixed(2)+"</b></p><div class='ff-actions'><button type='button' id='ffFarmerViewOrders'>Accepted / To Pack చూడండి</button><button type='button' class='ff-later' id='ffFarmerLater'>తర్వాత</button></div></section>";
 document.getElementById("ffFarmerViewOrders").onclick=()=>{layer.remove();if(!location.pathname.endsWith("/orders.html"))location.href="to-pack.html";};
 document.getElementById("ffFarmerLater").onclick=()=>layer.remove();
 playSound();
}
async function checkOrders(){
 if(checking)return;
 if(document.visibilityState!=="visible"){setTimeout(checkOrders,3000);return;}
 const token=getToken();if(!token)return;
 checking=true;
 try{
  const response=await fetch(API+"/seller/orders",{method:"GET",cache:"no-store",headers:{Authorization:"Bearer "+token,Accept:"application/json"}});
  const data=await response.json().catch(()=>({}));
  if(!response.ok||!data.success)throw new Error(data.error||"Orders check failed");
  const orders=Array.isArray(data.orders)?data.orders:[];
  const current=new Set(orders.map(o=>String(o.id||"")).filter(Boolean));
  const snapshot=orders.map(o=>[o.id,o.status,o.sellerStatus,o.updatedAt,o.packedAt,o.deliveryAssignedAt].map(v=>String(v??"")).join("|")).join("||");
  const seen=loadSeen();
  if(knownIds===null){
   knownIds=current;lastSnapshot=snapshot;
   const now=Date.now();
   const recentUnseen=orders.filter(o=>{
    const id=String(o.id||"");
    const created=Date.parse(o.createdAt||"");
    return id&&!seen.has(id)&&Number.isFinite(created)&&now-created>=-60000&&now-created<=5*60*1000;
   });
   recentUnseen.forEach(o=>{seen.add(String(o.id));showOrder(o);});
   current.forEach(id=>seen.add(id));saveSeen(seen);
   if(document.body.dataset.orderPage&&typeof window.loadOrders==="function")window.loadOrders();
  } else {
   const fresh=orders.filter(o=>o.id&&!knownIds.has(String(o.id))&&!seen.has(String(o.id)));
   current.forEach(id=>knownIds.add(id));
   fresh.forEach(o=>seen.add(String(o.id)));
   saveSeen(seen);
   if(snapshot!==lastSnapshot&&document.body.dataset.orderPage&&typeof window.loadOrders==="function")window.loadOrders();
   lastSnapshot=snapshot;
   fresh.forEach(showOrder);
  }
 }catch(e){console.warn("FarmFresh new order alert check:",e.message);}
 finally{checking=false;if(getToken())setTimeout(checkOrders,2000);}
}
setTimeout(checkOrders,300);
document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible")setTimeout(checkOrders,250);});
})();