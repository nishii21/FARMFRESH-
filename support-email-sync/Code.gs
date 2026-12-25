/**
 * FarmFresh Support Email Sync + Gmail Reply
 *
 * Script Properties:
 *   FARMFRESH_WORKER_URL
 *   FARMFRESH_EMAIL_SYNC_SECRET
 *
 * Support mailbox: farmfreshcontactsupport@gmail.com
 */
const SUPPORT_EMAIL = "farmfreshcontactsupport@gmail.com";
const MAX_EMAILS_PER_SYNC = 100;
const MAX_BODY_LENGTH = 10000;

function farmFreshJson(data) {
  return ContentService.createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}

function farmFreshSecret() {
  const secret = String(
    PropertiesService.getScriptProperties()
      .getProperty("FARMFRESH_EMAIL_SYNC_SECRET") || ""
  ).trim();
  if (!secret) throw new Error("Missing FARMFRESH_EMAIL_SYNC_SECRET Script Property.");
  return secret;
}

function farmFreshConfig() {
  const props = PropertiesService.getScriptProperties();
  const workerUrl = String(
    props.getProperty("FARMFRESH_WORKER_URL") || ""
  ).trim().replace(/\/+$/, "");
  const secret = farmFreshSecret();
  if (!workerUrl) throw new Error("Missing FARMFRESH_WORKER_URL Script Property.");
  return { workerUrl: workerUrl, secret: secret };
}

function farmFreshAddresses(value) {
  return (String(value || "").match(
    /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi
  ) || []).map(function(address) {
    return address.toLowerCase();
  });
}

function farmFreshIsAutomated(from) {
  const addresses = farmFreshAddresses(from);
  if (!addresses.length) return true;
  return addresses.some(function(address) {
    return /(^|[._+-])(no[-_.]?reply|mailer[-_.]?daemon|donotreply|newsletter)([.@_+-]|$)/i.test(address);
  });
}

/**
 * Imports only Primary-category inbox messages addressed to the exact
 * support mailbox. The Worker should deduplicate using gmailMessageId.
 */
function syncFarmFreshSupportEmails() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    console.log("FarmFresh sync skipped: another sync is running.");
    return;
  }

  let imported = 0;
  let skipped = 0;
  let failed = 0;

  try {
    const config = farmFreshConfig();
    const query = "in:inbox category:primary to:" +
      SUPPORT_EMAIL + " -from:" + SUPPORT_EMAIL;
    const threads = GmailApp.search(query, 0, MAX_EMAILS_PER_SYNC);

    threads.forEach(function(thread) {
      thread.getMessages().forEach(function(mail) {
        try {
          const from = mail.getFrom() || "";
          const to = mail.getTo() || "";
          const recipients = farmFreshAddresses(to);

          if (!recipients.includes(SUPPORT_EMAIL)) {
            skipped++;
            return;
          }
          if (farmFreshAddresses(from).includes(SUPPORT_EMAIL)) {
            skipped++;
            return;
          }
          if (farmFreshIsAutomated(from)) {
            skipped++;
            return;
          }

          const payload = {
            gmailMessageId: mail.getId(),
            emailFrom: from,
            emailTo: to,
            subject: mail.getSubject() || "FarmFresh Support",
            message: (mail.getPlainBody() || "").slice(0, MAX_BODY_LENGTH) ||
              "(No plain-text message body)",
            receivedAt: mail.getDate().toISOString()
          };

          const response = UrlFetchApp.fetch(
            config.workerUrl + "/support/email-ingest",
            {
              method: "post",
              contentType: "application/json",
              headers: { "X-FarmFresh-Mail-Secret": config.secret },
              payload: JSON.stringify(payload),
              muteHttpExceptions: true
            }
          );

          const status = response.getResponseCode();
          if (status >= 200 && status < 300) {
            imported++;
          } else {
            failed++;
            console.error(
              "FarmFresh ingest failed. Message ID: " + mail.getId() +
              " HTTP: " + status + " Response: " + response.getContentText()
            );
          }
        } catch (error) {
          failed++;
          console.error("FarmFresh message processing failed: " + String(error));
        }
      });
    });

    console.log(
      "FarmFresh sync finished. Imported: " + imported +
      ", Skipped: " + skipped + ", Failed: " + failed
    );
  } finally {
    lock.releaseLock();
  }
}

/** Replaces the existing sync trigger with one five-minute trigger. */
function installFarmFreshEmailSyncTrigger() {
  farmFreshConfig();
  ScriptApp.getProjectTriggers()
    .filter(function(trigger) {
      return trigger.getHandlerFunction() === "syncFarmFreshSupportEmails";
    })
    .forEach(function(trigger) {
      ScriptApp.deleteTrigger(trigger);
    });

  ScriptApp.newTrigger("syncFarmFreshSupportEmails")
    .timeBased()
    .everyMinutes(5)
    .create();

  console.log("FarmFresh five-minute sync trigger installed.");
}

/**
 * Receives Admin replies from the Cloudflare Worker and sends them via Gmail.
 * Worker request: { action, secret, to, subject, message }
 */
function doPost(e) {
  try {
    const expected = farmFreshSecret();
    const data = JSON.parse(
      e && e.postData && e.postData.contents
        ? e.postData.contents
        : "{}"
    );

    if (!data.secret || String(data.secret) !== expected) {
      return farmFreshJson({ success: false, sent: false, error: "Unauthorized request." });
    }

    if (data.action !== "sendReply") {
      return farmFreshJson({ success: false, sent: false, error: "Unsupported action." });
    }

    const addresses = farmFreshAddresses(data.to);
    const recipient = addresses.length ? addresses[0] : "";
    const subject = String(data.subject || "FarmFresh Support").trim().slice(0, 180);
    const message = String(data.message || "").trim().slice(0, 5000);

    if (!recipient || recipient === SUPPORT_EMAIL || !message) {
      return farmFreshJson({
        success: false,
        sent: false,
        error: "A valid recipient and reply message are required."
      });
    }

    GmailApp.sendEmail(
      recipient,
      /^re:/i.test(subject) ? subject : "Re: " + subject,
      message,
      { name: "FarmFresh Support", replyTo: SUPPORT_EMAIL }
    );

    return farmFreshJson({ success: true, sent: true });
  } catch (error) {
    console.error("FarmFresh Gmail reply failed: " +
      String(error && error.stack || error));
    return farmFreshJson({
      success: false,
      sent: false,
      error: String(error && error.message || error).slice(0, 300)
    });
  }
}

/**
 * Run this manually ONCE from the Apps Script editor and approve Gmail access.
 * It creates and deletes a temporary draft; it does not send an email.
 */
function authorizeFarmFreshGmail() {
  farmFreshSecret();
  const draft = GmailApp.createDraft(
    SUPPORT_EMAIL,
    "FarmFresh authorization check",
    "Temporary draft; safe to delete."
  );
  draft.deleteDraft();
  console.log("FarmFresh Gmail authorization completed.");
}

/** Checks configuration without logging secret values. */
function checkFarmFreshConfig() {
  const props = PropertiesService.getScriptProperties();
  const result = {
    workerUrlConfigured: Boolean(props.getProperty("FARMFRESH_WORKER_URL")),
    emailSyncSecretConfigured: Boolean(props.getProperty("FARMFRESH_EMAIL_SYNC_SECRET")),
    supportMailbox: SUPPORT_EMAIL
  };
  console.log(JSON.stringify(result));
  return result;
}
