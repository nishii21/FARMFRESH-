(()=>{"use strict";
let deferredPrompt=null;
const isInstalled=()=>window.matchMedia("(display-mode: standalone)").matches||window.navigator.standalone===true;
const hide=()=>{const el=document.getElementById("ffAdminInstallOverlay");if(el)el.remove();};
function showHelp(){const h=document.getElementById("ffAdminInstallHelp");const b=document.getElementById("ffAdminInstallNow");if(h)h.hidden=false;if(b)b.textContent="సరే";}
function show(){
 if(isInstalled()||sessionStorage.getItem("ffAdminInstallDismissed")==="yes"||document.getElementById("ffAdminInstallOverlay"))return;
 const style=document.createElement("style");style.id="ffAdminInstallStyles";
 style.textContent=`
 #ffAdminInstallOverlay{position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(0,0,0,.58);font-family:Arial,sans-serif}
 #ffAdminInstallDialog{width:min(100%,370px);box-sizing:border-box;background:#fff;border-radius:22px;padding:25px 21px 20px;text-align:center;box-shadow:0 16px 55px #0005;color:#243b2b}
 #ffAdminInstallDialog h2{margin:10px 0 7px;color:#176b3a;font-size:23px}
 #ffAdminInstallDialog p{margin:7px 0 16px;font-size:14px;line-height:1.5}
 #ffAdminInstallDialog button{border:0;border-radius:25px;padding:13px 18px;font-size:15px;font-weight:bold;cursor:pointer}
 #ffAdminInstallNow{display:block;width:100%;background:#176b3a;color:#fff}
 #ffAdminInstallClose{margin-top:8px;background:#eef5ed;color:#176b3a;width:100%}
 #ffAdminInstallHelp{margin-top:13px;padding:11px;background:#f1f8ef;border-radius:12px;text-align:left;font-size:13px;line-height:1.55}
 #ffAdminInstallHelp[hidden]{display:none}`;
 document.head.appendChild(style);
 const el=document.createElement("section");el.id="ffAdminInstallOverlay";el.setAttribute("role","dialog");el.setAttribute("aria-modal","true");
 el.innerHTML='<div id="ffAdminInstallDialog"><img src="../icons/farmfresh-admin-app-192.png?v=3" alt="FarmFresh Admin" width="76" height="76" style="display:block;margin:0 auto 8px;border-radius:18px"><h2>Install FarmFresh Admin</h2><p>FarmFresh Admin App ను మీ మొబైల్‌లో ఇన్‌స్టాల్ చేసుకోండి. ఒక్క టచ్‌తో తెరవండి!</p><button type="button" id="ffAdminInstallNow">Install App</button><div id="ffAdminInstallHelp" hidden>Chrome లో పై మూడు చుక్కలు (⋮) నొక్కి <b>Install app</b> లేదా <b>Add to Home screen</b> ఎంచుకోండి.</div><button type="button" id="ffAdminInstallClose">తర్వాత చూద్దాం</button></div>';
 document.body.appendChild(el);
 document.getElementById("ffAdminInstallNow").addEventListener("click",async()=>{if(deferredPrompt){deferredPrompt.prompt();const choice=await deferredPrompt.userChoice;if(choice&&choice.outcome==="accepted")hide();deferredPrompt=null;}else showHelp();});
 document.getElementById("ffAdminInstallClose").addEventListener("click",()=>{sessionStorage.setItem("ffAdminInstallDismissed","yes");hide();});
}
window.addEventListener("beforeinstallprompt",e=>{e.preventDefault();deferredPrompt=e;});
window.addEventListener("appinstalled",hide);
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",()=>setTimeout(show,1200));else setTimeout(show,1200);
})();