/**
 * Model Registry
 * Imports and registers all Mongoose models in a deterministic order so that
 * populate()/ref resolution works regardless of require order elsewhere.
 */

const User = require('./User');
const Job = require('./Job');
const Application = require('./Application');
const Notification = require('./Notification');
const RefreshToken = require('./RefreshToken');
const OTP = require('./OTP');
const Assessment = require('./Assessment');
const AssessmentResult = require('./AssessmentResult');
const Conversation = require('./Conversation');
const Message = require('./Message');
const Report = require('./Report');
const Wallet = require('./Wallet');
const Transaction = require('./Transaction');
const BankAccount = require('./BankAccount');
const AuditLog = require('./AuditLog');
const ResumeUnlock = require('./ResumeUnlock');
const CandidateSubmission = require('./CandidateSubmission');
const { seedAssessments } = require('./seedAssessment');

module.exports = {
  User,
  Job,
  Application,
  Notification,
  RefreshToken,
  OTP,
  Assessment,
  AssessmentResult,
  Conversation,
  Message,
  Report,
  Wallet,
  Transaction,
  BankAccount,
  AuditLog,
  ResumeUnlock,
  CandidateSubmission,
  seedAssessments,
};
