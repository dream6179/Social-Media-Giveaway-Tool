// Cooldown batch email dispatcher using Resend API

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderWinnerEmailHtml({
  eventName,
  prizeTier,
  prizeName,
  prizeDescription,
  prizeCode,
  dcId,
  supportEmail
}) {
  const safeEvent = escapeHtml(eventName);
  const safeTier = escapeHtml(prizeTier);
  const safePrize = escapeHtml(prizeName);
  const safeDesc = escapeHtml(prizeDescription);
  const safeCode = escapeHtml(prizeCode);
  const safeDc = escapeHtml(dcId);
  const safeSupport = escapeHtml(supportEmail);

  return `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>恭喜你在【${safeEvent}】抽卡活動中獎啦！</title>
</head>
<body style="margin:0;padding:24px;background-color:#F7F3EC;font-family:-apple-system,BlinkMacSystemFont,'Noto Sans TC','PingFang TC','Microsoft JhengHei',sans-serif;color:#3D352E;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background-color:#FFFDF9;border:1px solid #E8E0D5;border-radius:16px;overflow:hidden;">
    <tr>
      <td style="padding:28px 28px 20px;background-color:#2E6F40;color:#FFFDF9;text-align:center;">
        <div style="font-size:13px;letter-spacing:2px;opacity:0.9;margin-bottom:6px;">FESTIVE GIVEAWAY DISPATCH</div>
        <h1 style="margin:0;font-size:22px;font-weight:700;line-height:1.4;">🎄 恭喜你在【${safeEvent}】中獎啦！</h1>
      </td>
    </tr>
    <tr>
      <td style="padding:28px;">
        <p style="margin:0 0 16px;font-size:15px;line-height:1.7;">嗨 <strong>${safeDc}</strong>，</p>
        <p style="margin:0 0 20px;font-size:15px;line-height:1.7;color:#5A4F45;">
          感謝你參與【${safeEvent}】社群節慶抽卡活動！你抽中的限量獎勵序號已完成冷卻期核對，以下為你的專屬中獎資訊：
        </p>

        <div style="background-color:#F7F3EC;border:1px solid #E8E0D5;border-radius:12px;padding:18px 20px;margin-bottom:20px;">
          <div style="display:inline-block;padding:3px 10px;border-radius:999px;background-color:#C84B31;color:#FFFDF9;font-size:12px;font-weight:700;letter-spacing:1px;margin-bottom:10px;">
            ${safeTier} 限量獎勵
          </div>
          <div style="font-size:18px;font-weight:700;color:#3D352E;margin-bottom:6px;">${safePrize}</div>
          ${safeDesc ? `<div style="font-size:13px;color:#7A6F64;line-height:1.6;">${safeDesc}</div>` : ''}
        </div>

        <div style="background-color:#FFFDF9;border:2px dashed #D4A359;border-radius:12px;padding:18px;text-align:center;margin-bottom:24px;">
          <div style="font-size:12px;color:#7A6F64;letter-spacing:1px;margin-bottom:8px;">你的專屬兌換序號</div>
          <div style="font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:20px;font-weight:700;color:#2E6F40;letter-spacing:1.5px;word-break:break-all;">
            ${safeCode}
          </div>
        </div>

        <p style="margin:0;font-size:13px;line-height:1.7;color:#7A6F64;">
          請妥善保管此序號，切勿公開張貼以免遭他人搶先兌換。祝你佳節愉快，我們下次節慶卡池見！
        </p>
      </td>
    </tr>
    <tr>
      <td style="padding:18px 28px;background-color:#F7F3EC;border-top:1px solid #E8E0D5;font-size:12px;color:#7A6F64;line-height:1.6;text-align:center;">
        本信件由系統自動發送；若有任何問題或序號異常，請直接回信或聯繫
        <a href="mailto:${safeSupport}" style="color:#C84B31;text-decoration:underline;">${safeSupport}</a>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export async function dispatchPendingEmails(db, env, now = Math.floor(Date.now() / 1000), batchLimit = 20) {
  const pendingRows = await db.query(
    `SELECT
       d.id AS draw_id,
       d.prize_code_id,
       u.email AS user_email,
       u.dc_id AS user_dc_id,
       e.name AS event_name,
       p.tier AS prize_tier,
       p.name AS prize_name,
       p.description AS prize_description,
       pc.code AS prize_code
     FROM draws d
     JOIN users u ON u.id = d.user_id
     JOIN events e ON e.id = d.event_id
     JOIN prizes p ON p.id = d.prize_id
     LEFT JOIN prize_codes pc ON pc.id = d.prize_code_id
     WHERE d.email_status = 'PENDING_SEND'
       AND e.dispatch_at IS NOT NULL
       AND e.dispatch_at <= ?
     ORDER BY d.created_at ASC
     LIMIT ?`,
    [now, batchLimit]
  );

  if (pendingRows.length === 0) {
    return { processed: 0, sent: 0, failed: 0, skipped: false };
  }

  const resendApiKey = env.RESEND_API_KEY;
  if (!resendApiKey) {
    console.warn(`[dispatchPendingEmails] ${pendingRows.length} emails ready to send, but RESEND_API_KEY is not configured.`);
    return {
      processed: 0,
      sent: 0,
      failed: 0,
      skipped: true,
      pendingCount: pendingRows.length,
      reason: 'RESEND_API_KEY is not configured in Worker secrets'
    };
  }

  const from = env.MAIL_FROM || '節慶活動派獎中心 <santa@mail.x778888778.com>';
  const replyTo = env.MAIL_REPLY_TO || 'x778888778@gmail.com';
  const supportEmail = env.SUPPORT_EMAIL || replyTo;

  let sent = 0;
  let failed = 0;

  for (const row of pendingRows) {
    const html = renderWinnerEmailHtml({
      eventName: row.event_name,
      prizeTier: row.prize_tier,
      prizeName: row.prize_name,
      prizeDescription: row.prize_description,
      prizeCode: row.prize_code || '（請洽管理員確認序號）',
      dcId: row.user_dc_id,
      supportEmail
    });

    try {
      const resp = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendApiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          from,
          to: [row.user_email],
          reply_to: replyTo,
          subject: `🎄 恭喜你在【${row.event_name}】抽卡活動中獎啦！`,
          html
        })
      });

      if (resp.ok) {
        await db.run(
          `UPDATE draws SET email_status = 'SENT', sent_at = ? WHERE id = ?`,
          [now, row.draw_id]
        );
        if (row.prize_code_id != null) {
          await db.run(
            `UPDATE prize_codes SET status = 'SENT' WHERE id = ?`,
            [row.prize_code_id]
          );
        }
        sent++;
      } else {
        const errText = await resp.text().catch(() => '');
        console.error(`[dispatchPendingEmails] Resend error for draw ${row.draw_id}: HTTP ${resp.status} ${errText}`);
        await db.run(`UPDATE draws SET email_status = 'FAILED' WHERE id = ?`, [row.draw_id]);
        failed++;
      }
    } catch (err) {
      console.error(`[dispatchPendingEmails] Network error for draw ${row.draw_id}:`, err);
      await db.run(`UPDATE draws SET email_status = 'FAILED' WHERE id = ?`, [row.draw_id]);
      failed++;
    }
  }

  return { processed: pendingRows.length, sent, failed, skipped: false };
}
