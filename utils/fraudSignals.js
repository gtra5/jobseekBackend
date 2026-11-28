/**
 * Advisory fraud/scam signals for the admin "investigate user" view.
 *
 * IMPORTANT: everything here is advisory context for a human reviewer —
 * nothing in this file suspends, bans, or otherwise takes action on an
 * account by itself. A keyword match or a messaging pattern is a reason
 * to look closer, not proof of wrongdoing; false positives are expected
 * and the admin is the one who decides what, if anything, happens next.
 *
 * Decrypting message content here is the exact "server legitimately needs
 * to read it" case described in utils/messageEncryption.js — this only
 * ever runs from an admin-only, authenticated investigate request.
 */

const Message = require('../models/Message');
const { decryptMessage } = require('./messageEncryption');

// Phrases commonly seen in job-scam messages (advance-fee scams, fake
// "equipment"/"training" charges, requests to move off-platform before
// any real vetting, requests for sensitive financial info up front). This
// list mirrors the kind of red flags consumer-protection guidance (FTC,
// BBB, LinkedIn's own safety pages) publishes for job seekers — it is not
// exhaustive and matching one is a prompt to read the conversation, not a
// verdict.
const SCAM_KEYWORDS = [
  'processing fee', 'registration fee', 'training fee', 'equipment fee',
  'background check fee', 'onboarding fee', 'starter kit',
  'wire transfer', 'western union', 'moneygram', 'money order',
  'gift card', 'itunes card', 'google play card', 'steam card',
  'bitcoin', 'cryptocurrency payment', 'crypto wallet', 'cash app', 'zelle',
  'whatsapp me', 'telegram me', 'text me on whatsapp',
  'urgent payment required', 'advance payment', 'refundable deposit',
  'send your bank details', 'bank account number', 'routing number',
  'social security number',
];

const MASS_MESSAGE_WINDOW_MS = 24 * 60 * 60 * 1000;
const MASS_MESSAGE_CONVERSATION_THRESHOLD = 3; // same text to 3+ different people
const NEW_ACCOUNT_DAYS = 3;
const NEW_ACCOUNT_MESSAGE_THRESHOLD = 20;
const RECENT_MESSAGE_SCAN_LIMIT = 100;

/**
 * @param {string} userId
 * @param {Date} userCreatedAt
 * @returns {Promise<{flags: Array<{type: string, severity: 'low'|'medium'|'high', detail: string}>, messagesScanned: number, accountAgeDays: number}>}
 */
const computeRiskSignals = async (userId, userCreatedAt) => {
  const flags = [];
  const accountAgeDays = Math.floor((Date.now() - new Date(userCreatedAt).getTime()) / (24 * 60 * 60 * 1000));

  const recentMessages = await Message.find({ sender: userId })
    .sort({ createdAt: -1 })
    .limit(RECENT_MESSAGE_SCAN_LIMIT)
    .select('content conversation createdAt');

  const decrypted = recentMessages.map((m) => ({
    text: decryptMessage(m.content),
    conversation: m.conversation.toString(),
    createdAt: m.createdAt,
  }));

  // 1. Scam-keyword scan
  const keywordHits = new Map(); // keyword -> count
  decrypted.forEach(({ text }) => {
    const lower = (text || '').toLowerCase();
    SCAM_KEYWORDS.forEach((kw) => {
      if (lower.includes(kw)) keywordHits.set(kw, (keywordHits.get(kw) || 0) + 1);
    });
  });
  if (keywordHits.size > 0) {
    const summary = [...keywordHits.entries()].map(([kw, count]) => `"${kw}" (${count}x)`).join(', ');
    flags.push({
      type: 'scam_keywords',
      severity: keywordHits.size >= 3 ? 'high' : 'medium',
      detail: `Common job-scam phrases appear in recent messages: ${summary}`,
    });
  }

  // 2. Mass-messaging pattern: identical text sent to several different
  // conversations within a short window.
  const byText = new Map(); // normalized text -> [{conversation, createdAt}]
  decrypted.forEach(({ text, conversation, createdAt }) => {
    const key = (text || '').trim().toLowerCase();
    if (key.length < 15) return; // too short to be a meaningful match
    if (!byText.has(key)) byText.set(key, []);
    byText.get(key).push({ conversation, createdAt });
  });
  for (const [text, occurrences] of byText.entries()) {
    const distinctConversations = new Set(occurrences.map((o) => o.conversation));
    if (distinctConversations.size < MASS_MESSAGE_CONVERSATION_THRESHOLD) continue;
    const timestamps = occurrences.map((o) => new Date(o.createdAt).getTime()).sort((a, b) => a - b);
    const spanMs = timestamps[timestamps.length - 1] - timestamps[0];
    if (spanMs <= MASS_MESSAGE_WINDOW_MS) {
      flags.push({
        type: 'mass_identical_message',
        severity: 'high',
        detail: `The same message was sent to ${distinctConversations.size} different conversations within 24 hours: "${text.slice(0, 80)}${text.length > 80 ? '…' : ''}"`,
      });
    }
  }

  // 3. New account, high message volume
  if (accountAgeDays <= NEW_ACCOUNT_DAYS && recentMessages.length >= NEW_ACCOUNT_MESSAGE_THRESHOLD) {
    flags.push({
      type: 'new_account_high_volume',
      severity: 'medium',
      detail: `Account is ${accountAgeDays} day(s) old but has already sent ${recentMessages.length}+ messages`,
    });
  }

  return { flags, messagesScanned: recentMessages.length, accountAgeDays };
};

module.exports = { computeRiskSignals, SCAM_KEYWORDS };
