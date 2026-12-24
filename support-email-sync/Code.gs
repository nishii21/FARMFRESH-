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
  const threads = GmailApp.search("in:inbox category:primary to:" + SUPPORT_EMAIL + " -from:" + SUPPORT_EMAIL, 0, 50);
  threads.forEach(thread => {
    thread.getMessages().forEach(mail => {
      const from = mail.getFrom() || "";
      const to = mail.getTo() || "";
      if (!to.toLowerCase().includes(SUPPORT_EMAIL) || from.toLowerCase().includes(SUPPORT_EMAIL)) return;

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
