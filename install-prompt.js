(()=>{"use strict";
let deferredPrompt=null;
const installed=()=>window.matchMedia("(display-mode: standalone)").matches||window.navigator.standalone===true;
function hide(){const el=document.getElementById("ffInstallBanner");if(el)el.remove();}
function show(){
 if(installed()||localStorage.getItem("ffCustomerAppInstalled")==="yes"||sessionStorage.getItem("ffInstallDismissed")==="yes")return;
 if(document.getElementById("ffInstallBanner"))return;
 const el=document.createElement("section");el.id="ffInstallBanner";
 el.innerHTML='<div class="ff-install-copy"><span class="ff-install-icon">🌿</span><div><b>Install FarmFresh App</b><small>మీ మొబైల్‌లో FarmFresh ను App లాగా వాడండి</small></div></div><div class="ff-install-actions"><button type="button" id="ffInstallNow">Install</button><button type="button" id="ffInstallClose" aria-label="Close">✕</button></div>';
 document.body.appendChild(el);
 document.getElementById("ffInstallNow").addEventListener("click",async()=>{
   if(deferredPrompt){
     deferredPrompt.prompt();
     const choice=await deferredPrompt.userChoice;
     if(choice&&choice.outcome==="accepted"){localStorage.setItem("ffCustomerAppInstalled","yes");hide();}
     deferredPrompt=null;
   }else{
     alert("FarmFresh install చేయడానికి Chrome లో పై మూడు చుక్కలు (⋮) నొక్కి 'Install app' లేదా 'Add to Home screen' ఎంచుకోండి.");
   }
 });
 document.getElementById("ffInstallClose").addEventListener("click",()=>{sessionStorage.setItem("ffInstallDismissed","yes");hide();});
}
window.addEventListener("beforeinstallprompt",event=>{event.preventDefault();deferredPrompt=event;});
window.addEventListener("appinstalled",()=>{localStorage.setItem("ffCustomerAppInstalled","yes");hide();});
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",()=>setTimeout(show,1200));else setTimeout(show,1200);
})();