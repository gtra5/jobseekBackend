/**
 * User Model
 * Represents both Job Seekers and Employers
 * Role: 'jobseeker' | 'employer' | 'admin'
 */

const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const PROFESSIONS = require('../constants/professions');

const userSchema = new mongoose.Schema(
  {
    email: {
      type: String,
      required: [true, 'Email is required'],
      unique: true,
      lowercase: true,
      trim: true,
      match: [/^\S+@\S+\.\S+$/, 'Please provide a valid email'],
    },
    password: {
      type: String,
      required: [true, 'Password is required'],
      minlength: [6, 'Password must be at least 6 characters'],
      select: false,
    },
    role: {
      type: String,
      enum: ['jobseeker', 'employer', 'admin'],
      default: 'jobseeker',
      required: true,
    },
    isVerified: {
      type: Boolean,
      default: false,
    },
    isEmailVerified: {
      type: Boolean,
      default: false,
    },
    // Professions/interests the user picks in profile settings — used to
    // personalize their default job feed in BrowseJobs.
    professions: {
      type: [String],
      enum: PROFESSIONS,
      default: [],
    },
    // Profile fields for all users
    firstName: {
      type: String,
      trim: true,
    },
    lastName: {
      type: String,
      trim: true,
    },
    phone: {
      type: String,
      trim: true,
    },
    avatar: {
      type: String,
      default: null,
    },
    avatarKey: {
      type: String,
      default: null,
      select: false, // storage detail, not for API responses
    },
    // Job Seeker specific fields
    profile: {
      headline: {
        type: String,
        trim: true,
      },
      skills: [
        {
          type: String,
          trim: true,
        },
      ],
      experience: [
        {
          title: String,
          company: String,
          location: String,
          startDate: Date,
          endDate: Date,
          current: { type: Boolean, default: false },
          description: String,
        },
      ],
      education: [
        {
          degree: String,
          institution: String,
          fieldOfStudy: String,
          startDate: Date,
          endDate: Date,
          description: String,
        },
      ],
      resume: {
        url: String,
        publicId: String,
        fileKey: String,   // where the file lives in the private R2 bucket
        fileName: String,  // original file name, shown when the employer downloads it
        uploadedAt: Date,
      },
      primaryCategory: {
        type: String,
        enum: [
          'Web Development',
          'Mobile Development',
          'UI/UX Design',
          'Data Science',
          'DevOps',
          'Cybersecurity',
          'Cloud Computing',
          'AI/ML',
          'Other',
        ],
        default: null,
      },
      preferredJobTypes: [
        {
          type: String,
          enum: ['Full-time', 'Part-time', 'Contract', 'Remote', 'Hybrid'],
        },
      ],
      preferredLocations: [String],
      expectedSalary: {
        min: { type: Number, min: [0, 'Salary cannot be negative'] },
        max: { type: Number, min: [0, 'Salary cannot be negative'] },
        currency: { type: String, default: 'USD' },
      },
      portfolioUrl: String,
      linkedinUrl: String,
      githubUrl: String,
      // Verified competency results from skill assessments
      verifiedSkills: [
        {
          skill: { type: String, trim: true },
          score: { type: Number, default: 0, min: 0, max: 100 },
          passed: { type: Boolean, default: false },
          verifiedAt: { type: Date },
        },
      ],
    },
    // Employer specific fields
    company: {
      name: {
        type: String,
        trim: true,
      },
      logo: {
        url: String,
        publicId: String,
        fileKey: String,
      },
      industry: String,
      companySize: {
        type: String,
        enum: ['1-10', '11-50', '51-200', '201-500', '501-1000', '1000+'],
      },
      website: String,
      description: String,
      foundedYear: Number,
      location: {
        address: String,
        city: String,
        state: String,
        country: String,
        zipCode: String,
      },
    },
    // Employer billing. Defaults to free. Only the payment webhooks, the
    // verify endpoint and admin overrides ever write this — never a profile
    // update — and an expired paid tier is treated as free when read (see
    // services/billingService.getEffectiveTier), so no cron is needed.
    subscription: {
      tier: {
        type: String,
        enum: ['free', 'basic', 'pro', 'enterprise'],
        default: 'free',
      },
      status: {
        type: String,
        enum: ['active', 'past_due', 'canceled'],
        default: 'active',
      },
      interval: { type: String, enum: ['monthly', 'yearly'], default: null },
      expiresAt: { type: Date, default: null },
      gatewaySubscriptionId: { type: String, default: null },
    },
    // Recruiter-agency (vendor) account: an employer account that may also
    // sign in at /vendor/login, manage client sub-accounts and submit
    // candidates. Granted by an admin.
    isVendor: {
      type: Boolean,
      default: false,
    },
    // Set on client sub-accounts a vendor created. The parent's plan
    // covers the sub-account's usage (see billingService.resolveBillingOwner).
    parentCompany: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    // Notification preferences
    notificationSettings: {
      email: {
        jobAlerts: { type: Boolean, default: true },
        applicationUpdates: { type: Boolean, default: true },
        messages: { type: Boolean, default: true },
        marketing: { type: Boolean, default: false },
      },
      push: {
        jobAlerts: { type: Boolean, default: true },
        applicationUpdates: { type: Boolean, default: true },
        messages: { type: Boolean, default: true },
      },
    },
    lastLogin: {
      type: Date,
      default: null,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    isDeleted: {
      type: Boolean,
      default: false,
    },
    deletedAt: {
      type: Date,
      default: null,
    },
    // Suspension is just isActive: false under the hood — the existing
    // login check already blocks any user with isActive === false — these
    // three fields only add the "why/when/who" audit trail so admins (and
    // the user, if you choose to show them a reason) know what happened.
    // Reactivating a user sets isActive back to true but deliberately
    // leaves this history in place rather than clearing it.
    suspensionReason: {
      type: String,
      trim: true,
      default: null,
    },
    suspendedAt: {
      type: Date,
      default: null,
    },
    suspendedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

// Index for faster queries
userSchema.index({ role: 1 });
// Supports jobAlertService's "find jobseekers following this profession"
// query (role + professions together) — without this, that query can only
// use the role index above and falls back to scanning every jobseeker's
// professions array by hand, which gets slower with every signup.
userSchema.index({ role: 1, professions: 1 });
userSchema.index({ isVerified: 1 });
userSchema.index({ parentCompany: 1 }, { sparse: true });
userSchema.index({ 'profile.verifiedSkills.skill': 1 });

/**
 * Hash password before saving.
 * Skipped when $locals.skipPasswordHash is true — used by the register
 * controller which stores a pre-hashed password from pendingData.
 */
userSchema.pre('save', async function () {
  if (!this.isModified('password')) return;
  if (this.$locals?.skipPasswordHash) return;   // already hashed — don't double-hash

  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);
});
/**
 * Compare password method
 * @param {string} candidatePassword - Password to compare
 * @returns {Promise<boolean>} Password match result
 */
userSchema.methods.comparePassword = async function (candidatePassword) {
  return await bcrypt.compare(candidatePassword, this.password);
};

/**
 * Get full name
 * @returns {string} Full name
 */
userSchema.virtual('fullName').get(function () {
  return `${this.firstName || ''} ${this.lastName || ''}`.trim();
});

/**
 * Get profile completion percentage
 * @returns {number} Completion percentage (0-100)
 */
userSchema.methods.getProfileCompletion = function () {
  if (this.role === 'jobseeker') {
    const fields = [
      this.firstName,
      this.lastName,
      this.phone,
      this.profile.headline,
      this.profile.skills?.length > 0,
      this.profile.experience?.length > 0,
      this.profile.education?.length > 0,
      this.profile.resume?.url,
    ];
    const completed = fields.filter(Boolean).length;
    return Math.round((completed / fields.length) * 100);
  } else if (this.role === 'employer') {
    const fields = [
      this.firstName,
      this.lastName,
      this.phone,
      this.company.name,
      this.company.industry,
      this.company.companySize,
      this.company.description,
      this.company.logo?.url,
    ];
    const completed = fields.filter(Boolean).length;
    return Math.round((completed / fields.length) * 100);
  }
  return 0;
};

// Ensure virtuals are included in JSON
userSchema.set('toJSON', { virtuals: true });
userSchema.set('toObject', { virtuals: true });

const User = mongoose.model('User', userSchema);

module.exports = User;
