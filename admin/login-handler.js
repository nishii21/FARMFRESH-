(function(){
"use strict";
const API="https://farmfresh-api.nishanthgangadhari666.workers.dev";
function byId(id){return document.getElementById(id);}
async function handleAdminLogin(){
 const key=(byId("adminKey")?.value||"").trim();
 const message=byId("message");
 const button=byId("loginBtn");
 if(!key){if(message)message.textContent="Enter the Admin API key.";return;}
 if(button){button.disabled=true;button.textContent="Logging in…";}
 if(message)message.textContent="Connecting securely to FarmFresh…";
 try{
  const response=await fetch(API+"/admin/delivery-drivers",{method:"GET",cache:"no-store",headers:{"Authorization":"Bearer "+key,"Content-Type":"application/json"}});
  const data=await response.json().catch(()=>({}));
  if(!response.ok||!data.success)throw new Error(data.error||("Login failed (HTTP "+response.status+")."));
  if(message)message.textContent="Login successful. Opening Admin Dashboard…";
  if(typeof window.completeAdminLogin!=="function")throw new Error("Dashboard loader did not start. Please refresh the page.");
  await window.completeAdminLogin(key);
 }catch(error){
  if(message)message.textContent=error.message==="Failed to fetch"?"Could not connect to FarmFresh server. Check your internet connection and try again.":error.message;
  if(button){button.disabled=false;button.textContent="Login";}
 }
}
window.login=handleAdminLogin;
document.addEventListener("DOMContentLoaded",function(){
 const button=byId("loginBtn");
 if(button){
  button.removeAttribute("onclick");
  button.addEventListener("click",handleAdminLogin);
 }
});
})();