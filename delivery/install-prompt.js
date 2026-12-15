(()=>{"use strict";
let deferredPrompt=null;
const isInstalled=()=>window.matchMedia("(display-mode: standalone)").matches||window.navigator.standalone===true;
const hide=()=>{const el=document.getElementById("ffPartnerInstallOverlay");if(el)el.remove();};
function showHelp(){const h=document.getElementById("ffPartnerInstallHelp");const b=document.getElementById("ffPartnerInstallNow");if(h)h.hidden=false;if(b)b.textContent="సరే";}
function show(){
 if(isInstalled()||sessionStorage.getItem("ffPartnerInstallDismissed")==="yes"||document.getElementById("ffPartnerInstallOverlay"))return;
 const style=document.createElement("style");style.id="ffPartnerInstallStyles";
 style.textContent=`
 #ffPartnerInstallOverlay{position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(0,0,0,.58);font-family:Arial,sans-serif}
 #ffPartnerInstallDialog{width:min(100%,370px);box-sizing:border-box;background:#fff;border-radius:22px;padding:25px 21px 20px;text-align:center;box-shadow:0 16px 55px #0005;color:#243b2b}
 #ffPartnerInstallDialog h2{margin:10px 0 7px;color:#176b3a;font-size:23px}
 #ffPartnerInstallDialog p{margin:7px 0 16px;font-size:14px;line-height:1.5}
 #ffPartnerInstallDialog button{border:0;border-radius:25px;padding:13px 18px;font-size:15px;font-weight:bold;cursor:pointer}
 #ffPartnerInstallNow{display:block;width:100%;background:#176b3a;color:#fff}
 #ffPartnerInstallClose{margin-top:8px;background:#eef5ed;color:#176b3a;width:100%}
 #ffPartnerInstallHelp{margin-top:13px;padding:11px;background:#f1f8ef;border-radius:12px;text-align:left;font-size:13px;line-height:1.55}
 #ffPartnerInstallHelp[hidden]{display:none}`;
 document.head.appendChild(style);
 const el=document.createElement("section");el.id="ffPartnerInstallOverlay";el.setAttribute("role","dialog");el.setAttribute("aria-modal","true");
 el.innerHTML='<div id="ffPartnerInstallDialog"><img src="../icons/farmfresh-delivery-partner-app-192.png?v=3" alt="FarmFresh Delivery Partner" width="76" height="76" style="display:block;margin:0 auto 8px;border-radius:18px"><h2>Install FarmFresh Delivery</h2><p>FarmFresh Delivery Partner App ను మీ మొబైల్‌లో ఇన్‌స్టాల్ చేసుకోండి. ఒక్క టచ్‌తో తెరవండి!</p><button type="button" id="ffPartnerInstallNow">Install App</button><div id="ffPartnerInstallHelp" hidden>Chrome లో పై మూడు చుక్కలు (⋮) నొక్కి <b>Install app</b> లేదా <b>Add to Home screen</b> ఎంచుకోండి.</div><button type="button" id="ffPartnerInstallClose">తర్వాత చూద్దాం</button></div>';
 document.body.appendChild(el);
 document.getElementById("ffPartnerInstallNow").addEventListener("click",async()=>{if(deferredPrompt){deferredPrompt.prompt();const choice=await deferredPrompt.userChoice;if(choice&&choice.outcome==="accepted")hide();deferredPrompt=null;}else showHelp();});
 document.getElementById("ffPartnerInstallClose").addEventListener("click",()=>{sessionStorage.setItem("ffPartnerInstallDismissed","yes");hide();});
}
window.addEventListener("beforeinstallprompt",e=>{e.preventDefault();deferredPrompt=e;});
window.addEventListener("appinstalled",hide);
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",()=>setTimeout(show,1200));else setTimeout(show,1200);
})();