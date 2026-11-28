/**
 * CandidateSubmission Model
 * A recruiter agency (vendor) submitting a candidate's profile to one of its
 * client sub-accounts, optionally against one of that client's jobs. The
 * candidate is plain data supplied by the vendor — they are not a platform
 * user — so only a resume URL is stored, never an uploaded file.
 */
const mongoose = require('mongoose');

const SUBMISSION_STATUSES = ['submitted', 'shortlisted', 'rejected'];

const candidateSubmissionSchema = new mongoose.Schema(
  {
    vendor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    client: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    job: { type: mongoose.Schema.Types.ObjectId, ref: 'Job', default: null },
    candidate: {
      firstName: { type: String, required: true, trim: true, maxlength: 80 },
      lastName: { type: String, required: true, trim: true, maxlength: 80 },
      email: { type: String, required: true, lowercase: true, trim: true, match: /^\S+@\S+\.\S+$/ },
      phone: { type: String, trim: true, maxlength: 30 },
      headline: { type: String, trim: true, maxlength: 140 },
      resumeUrl: { type: String, trim: true, maxlength: 500 },
    },
    notes: { type: String, trim: true, maxlength: 1000 },
    status: { type: String, enum: SUBMISSION_STATUSES, default: 'submitted' },
  },
  { timestamps: true },
);

candidateSubmissionSchema.index({ vendor: 1, createdAt: -1 });
candidateSubmissionSchema.index({ client: 1, createdAt: -1 });

module.exports = mongoose.model('CandidateSubmission', candidateSubmissionSchema);
module.exports.STATUSES = SUBMISSION_STATUSES;
