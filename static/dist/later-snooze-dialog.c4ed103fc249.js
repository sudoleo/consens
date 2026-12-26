var f=Object.defineProperty;var c=(t,n)=>f(t,"name",{value:n,configurable:!0});(function(){"use strict";const t=window.App,n=c(a=>new Date(a.getTime()-a.getTimezoneOffset()*6e4).toISOString().slice(0,16),"local");let e;function u({opener:a,keyboard:d,previous:l,change:r}){e||(e=document.createElement("dialog"),e.className="modal confirm-dialog chat-snooze",e.setAttribute("aria-labelledby","snoozeTitle"),e.innerHTML=`
        <form class="modal-content confirm-modal-content">
          <h2 id="snoozeTitle">Snooze chat</h2>
          <p>Questions, approvals, errors and new messages bring this chat back early. No run will start.</p>
          <label><span></span><input type="datetime-local" required></label>
          <button type="button" class="chats-more">Remove reminder</button>
          <div class="confirm-modal-actions">
            <button type="button" class="btn-free confirm-cancel">Cancel</button>
            <button type="submit" class="btn-pro confirm-accept">Snooze</button>
          </div>
        </form>`,document.body.append(e),t.modalDialog.bind(e),e.querySelector(".confirm-cancel").onclick=()=>t.modalDialog.close(e));const o=e.querySelector("input"),m=e.querySelector(".chats-more"),p=Intl.DateTimeFormat().resolvedOptions().timeZone;e.querySelector("label span").textContent=t.t("Return time ({zone})",{zone:p});const i=new Date(Date.now());i.setDate(i.getDate()+1),i.setHours(9,0,0,0),o.value=n(l>Date.now()?new Date(l):i),o.setCustomValidity(""),o.oninput=()=>o.setCustomValidity(""),m.hidden=!l,m.onclick=()=>{t.modalDialog.close(e),r(null)},e.querySelector("form").onsubmit=b=>{b.preventDefault();const s=new Date(o.value);if(!(s.getTime()>Date.now())||n(s)!==o.value){o.setCustomValidity(t.t("Choose a valid time in the future.")),o.reportValidity();return}t.modalDialog.close(e),r(s.getTime(),{previous:l,keyboard:d})},t.modalDialog.open(e,{opener:a,focus:o})}c(u,"open"),t.snoozeDialog=Object.freeze({open:u})})();
