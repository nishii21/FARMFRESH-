(()=>{"use strict";
let deferredPrompt=null;
const installed=()=>window.matchMedia("(display-mode: standalone)").matches||window.navigator.standalone===true;
function hide(){const el=document.getElementById("ffInstallOverlay");if(el)el.remove();}
function showHelp(){
 const help=document.getElementById("ffInstallHelp");
 const action=document.getElementById("ffInstallNow");
 if(help)help.hidden=false;
 if(action)action.textContent="సరే";
}
function show(){
 if(installed()||sessionStorage.getItem("ffInstallDismissed")==="yes")return;
 if(document.getElementById("ffInstallOverlay"))return;
 const style=document.createElement("style");
 style.id="ffInstallStyles";
 style.textContent=`
 #ffInstallOverlay{position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(0,0,0,.58);font-family:Arial,sans-serif}
 #ffInstallDialog{width:min(100%,370px);box-sizing:border-box;background:#fff;border-radius:22px;padding:25px 21px 20px;text-align:center;box-shadow:0 16px 55px #0005;color:#243b2b;animation:ffInstallPop .22s ease-out}
 #ffInstallDialog .ff-install-icon{font-size:48px;line-height:1.2}
 #ffInstallDialog h2{margin:10px 0 7px;color:#176b3a;font-size:23px}
 #ffInstallDialog p{margin:7px 0 16px;font-size:14px;line-height:1.5}
 #ffInstallDialog button{border:0;border-radius:25px;padding:13px 18px;font-size:15px;font-weight:bold;cursor:pointer}
 #ffInstallNow{display:block;width:100%;background:#176b3a;color:#fff}
 #ffInstallClose{margin-top:8px;background:#eef5ed;color:#176b3a;width:100%}
 #ffInstallHelp{margin-top:13px;padding:11px;background:#f1f8ef;border-radius:12px;text-align:left;font-size:13px;line-height:1.55}
 #ffInstallHelp[hidden]{display:none}
 @keyframes ffInstallPop{from{opacity:0;transform:translateY(12px) scale(.97)}to{opacity:1;transform:translateY(0) scale(1)}}
 `;
 document.head.appendChild(style);
 const el=document.createElement("section");el.id="ffInstallOverlay";el.setAttribute("role","dialog");el.setAttribute("aria-modal","true");el.setAttribute("aria-labelledby","ffInstallTitle");
 el.innerHTML='<div id="ffInstallDialog"><img class="ff-install-icon" src="icons/farmfresh-delivery-app-192.png?v=2" alt="FarmFresh" width="76" height="76" style="display:block;margin:0 auto 8px;border-radius:18px"><h2 id="ffInstallTitle">Install FarmFresh</h2><p>FarmFresh App ను మీ మొబైల్‌లో ఇన్‌స్టాల్ చేసుకోండి. ఒక్క టచ్‌తో తెరవండి!</p><button type="button" id="ffInstallNow">Install App</button><div id="ffInstallHelp" hidden>Chrome లో పై మూడు చుక్కలు (⋮) నొక్కి <b>Install app</b> లేదా <b>Add to Home screen</b> ఎంచుకోండి.</div><button type="button" id="ffInstallClose">తర్వాత చూద్దాం</button></div>';
 document.body.appendChild(el);
 document.getElementById("ffInstallNow").addEventListener("click",async()=>{
   if(deferredPrompt){
     deferredPrompt.prompt();
     const choice=await deferredPrompt.userChoice;
     if(choice&&choice.outcome==="accepted"){localStorage.setItem("ffCustomerAppInstalled","yes");hide();}
     deferredPrompt=null;
   }else{showHelp();}
 });
 document.getElementById("ffInstallClose").addEventListener("click",()=>{sessionStorage.setItem("ffInstallDismissed","yes");hide();});
}
window.addEventListener("beforeinstallprompt",event=>{event.preventDefault();deferredPrompt=event;});
window.addEventListener("appinstalled",()=>{localStorage.setItem("ffCustomerAppInstalled","yes");hide();});
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",()=>setTimeout(show,1200));else setTimeout(show,1200);
})();