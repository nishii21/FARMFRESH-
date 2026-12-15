(()=>{"use strict";
let deferredPrompt=null;
const isInstalled=()=>window.matchMedia("(display-mode: standalone)").matches||window.navigator.standalone===true;
const hide=()=>{const el=document.getElementById("ffFarmerInstallOverlay");if(el)el.remove();};
function showHelp(){const h=document.getElementById("ffFarmerInstallHelp");const b=document.getElementById("ffFarmerInstallNow");if(h)h.hidden=false;if(b)b.textContent="సరే";}
function show(){
 if(isInstalled()||sessionStorage.getItem("ffFarmerInstallDismissed")==="yes"||document.getElementById("ffFarmerInstallOverlay"))return;
 const style=document.createElement("style");style.id="ffFarmerInstallStyles";
 style.textContent=`
 #ffFarmerInstallOverlay{position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(0,0,0,.58);font-family:Arial,sans-serif}
 #ffFarmerInstallDialog{width:min(100%,370px);box-sizing:border-box;background:#fff;border-radius:22px;padding:25px 21px 20px;text-align:center;box-shadow:0 16px 55px #0005;color:#243b2b}
 #ffFarmerInstallDialog h2{margin:10px 0 7px;color:#176b3a;font-size:23px}
 #ffFarmerInstallDialog p{margin:7px 0 16px;font-size:14px;line-height:1.5}
 #ffFarmerInstallDialog button{border:0;border-radius:25px;padding:13px 18px;font-size:15px;font-weight:bold;cursor:pointer}
 #ffFarmerInstallNow{display:block;width:100%;background:#176b3a;color:#fff}
 #ffFarmerInstallClose{margin-top:8px;background:#eef5ed;color:#176b3a;width:100%}
 #ffFarmerInstallHelp{margin-top:13px;padding:11px;background:#f1f8ef;border-radius:12px;text-align:left;font-size:13px;line-height:1.55}
 #ffFarmerInstallHelp[hidden]{display:none}`;
 document.head.appendChild(style);
 const el=document.createElement("section");el.id="ffFarmerInstallOverlay";el.setAttribute("role","dialog");el.setAttribute("aria-modal","true");
 el.innerHTML='<div id="ffFarmerInstallDialog"><img src="../icons/farmfresh-farmer-seller-app-192.png?v=3" alt="FarmFresh Farmer" width="76" height="76" style="display:block;margin:0 auto 8px;border-radius:18px"><h2>Install FarmFresh Farmer</h2><p>FarmFresh Farmer App ను మీ మొబైల్‌లో ఇన్‌స్టాల్ చేసుకోండి. ఒక్క టచ్‌తో తెరవండి!</p><button type="button" id="ffFarmerInstallNow">Install App</button><div id="ffFarmerInstallHelp" hidden>Chrome లో పై మూడు చుక్కలు (⋮) నొక్కి <b>Install app</b> లేదా <b>Add to Home screen</b> ఎంచుకోండి.</div><button type="button" id="ffFarmerInstallClose">తర్వాత చూద్దాం</button></div>';
 document.body.appendChild(el);
 document.getElementById("ffFarmerInstallNow").addEventListener("click",async()=>{if(deferredPrompt){deferredPrompt.prompt();const choice=await deferredPrompt.userChoice;if(choice&&choice.outcome==="accepted")hide();deferredPrompt=null;}else showHelp();});
 document.getElementById("ffFarmerInstallClose").addEventListener("click",()=>{sessionStorage.setItem("ffFarmerInstallDismissed","yes");hide();});
}
window.addEventListener("beforeinstallprompt",e=>{e.preventDefault();deferredPrompt=e;});
window.addEventListener("appinstalled",hide);
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",()=>setTimeout(show,1200));else setTimeout(show,1200);
})();