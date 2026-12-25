/**
 * FarmFresh Gmail -> Admin Support Inbox sync.
 * Uses Apps Script's built-in GmailApp service; Gmail API enablement is not required.
 * Script properties required:
 * FARMFRESH_WORKER_URL
 * FARMFRESH_EMAIL_SYNC_SECRET
 */
const SUPPORT_EMAIL = "farmfreshcontactsupport@gmail.com";

function syncFarmFreshSupportEmails() {
  const props = PropertiesService.getScriptProperties();
  const workerUrl = (props.getProperty("FARMFRESH_WORKER_URL") || "").replace(/\/$/, "");
  const secret = props.getProperty("FARMFRESH_EMAIL_SYNC_SECRET") || "";
  if (!workerUrl || !secret) throw new Error("Missing FarmFresh Script Properties.");

  // Import only genuine Primary inbox mail addressed to FarmFresh Support. This avoids
  // newsletters, promotions, social notifications and automated setup/update emails.
  const threads = GmailApp.search("in:inbox to:" + SUPPORT_EMAIL + " -from:" + SUPPORT_EMAIL, 0, 100);
  threads.forEach(thread => {
    thread.getMessages().forEach(mail => {
      const from = mail.getFrom() || "";
      const to = mail.getTo() || "";
      // Gmail search returns whole threads. Re-check EACH message so old/unrelated
      // messages in a matching thread are never imported into FarmFresh.
      const toAddresses = (to.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || [])
        .map(address => address.toLowerCase());
      if (!toAddresses.includes(SUPPORT_EMAIL) ||
          from.toLowerCase().includes(SUPPORT_EMAIL)) return;

      const response = UrlFetchApp.fetch(workerUrl + "/support/email-ingest", {
        method: "post",
        contentType: "application/json",
        headers: { "X-FarmFresh-Mail-Secret": secret },
        payload: JSON.stringify({
          gmailMessageId: mail.getId(),
          emailFrom: from,
          emailTo: to,
          subject: mail.getSubject() || "Email Support",
          message: (mail.getPlainBody() || "").slice(0, 10000) || "(No plain-text message body)",
          receivedAt: mail.getDate().toISOString()
        }),
        muteHttpExceptions: true
      });
      if (response.getResponseCode() < 200 || response.getResponseCode() >= 300) {
        console.error("FarmFresh ingest failed: " + mail.getId() + " " + response.getResponseCode() + " " + response.getContentText());
      }
    });
  });
}

function installFarmFreshEmailSyncTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === "syncFarmFreshSupportEmails")
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("syncFarmFreshSupportEmails").timeBased().everyMinutes(5).create();
}

/**
 * Worker -> Gmail outbound reply endpoint.
 * Deploy this Apps Script project as a Web app after updating the live project.
 * Required Script Property: FARMFRESH_EMAIL_SYNC_SECRET (same secret as the Worker).
 */
function doPost(e) {
  try {
    const data = JSON.parse((e && e.postData && e.postData.contents) || "{}");
    const props = PropertiesService.getScriptProperties();
    const expected = props.getProperty("FARMFRESH_EMAIL_SYNC_SECRET") || "";
    if (!expected || !data.secret || data.secret !== expected) {
      return ContentService.createTextOutput(JSON.stringify({success:false,error:"Unauthorized"}))
        .setMimeType(ContentService.MimeType.JSON);
    }
    if (data.action !== "sendReply") {
      return ContentService.createTextOutput(JSON.stringify({success:false,error:"Unsupported action"}))
        .setMimeType(ContentService.MimeType.JSON);
    }
    const recipient = String(data.to || "").match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}/i);
    const subject = String(data.subject || "FarmFresh Support").trim().slice(0,180);
    const message = String(data.message || "").trim().slice(0,5000);
    if (!recipient || recipient[0].toLowerCase() === SUPPORT_EMAIL || !message) {
      return ContentService.createTextOutput(JSON.stringify({success:false,error:"Valid recipient and reply message are required"}))
        .setMimeType(ContentService.MimeType.JSON);
    }
    GmailApp.sendEmail(recipient[0], subject.indexOf("Re:") === 0 ? subject : "Re: " + subject, message, {
      name: "FarmFresh Support",
      replyTo: SUPPORT_EMAIL
    });
    return ContentService.createTextOutput(JSON.stringify({success:true,sent:true}))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (error) {
    return ContentService.createTextOutput(JSON.stringify({success:false,error:String(error && error.message || error)}))
      .setMimeType(ContentService.MimeType.JSON);
  }
}
