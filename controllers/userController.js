/**
 * User Controller
 * Handles user profile management and updates
 */

const asyncHandler = require("../utils/asyncHandler");
const ApiResponse = require("../utils/apiResponse");
const User = require("../models/User");
const PROFESSIONS = require("../constants/professions");
const {
  uploadFileBuffer,
  deleteFileByKey,
  generateAccessUrl,
} = require("../services/uploadService");
const { keyFromUrl, isResumeKey } = require("../config/storage");
const { purgeUser } = require("../services/cleanupService");

/**
 * GET /api/users/:id
 * Get job seeker profile by ID (employer only).
 * Returns employer-safe profile data excluding sensitive information.
 */
const getUserById = asyncHandler(async (req, res) => {
  const { id } = req.params;

  // Find user and verify they are a jobseeker
  const user = await User.findOne({ _id: id, role: "jobseeker" }).select(
    "firstName lastName avatar role professions " +
      "profile.headline profile.skills profile.experience profile.education " +
      "profile.portfolioUrl profile.linkedinUrl profile.githubUrl " +
      "profile.preferredJobTypes profile.primaryCategory profile.preferredLocations " +
      "profile.verifiedSkills",
  );

  if (!user) {
    return ApiResponse.notFound(res, "User not found");
  }

  return ApiResponse.success(res, 200, "User retrieved successfully", { user });
});

/**
 * GET /api/users/:id/public
 * Public profile endpoint — safe for any authenticated user (employer, jobseeker, admin).
 * Strips all PII that is not intended to be public:
 *   - password (always excluded)
 *   - phone (private contact detail)
 *   - notificationSettings (internal preference)
 *   - email (private — employers contact via in-app chat, not direct email)
 *   - isDeleted, deletedAt, isActive (internal flags)
 * Returns only: name, avatar, headline, skills, professions, verifiedSkills,
 * preferredJobTypes, portfolioUrl, linkedinUrl, githubUrl, role,
 * and (for employers) company name + logo + industry.
 */
const getPublicProfile = asyncHandler(async (req, res) => {
  const { id } = req.params;

  const user = await User.findOne({ _id: id, isDeleted: false, isActive: true }).select(
    "firstName lastName avatar role professions " +
      "profile.headline profile.skills profile.verifiedSkills " +
      "profile.portfolioUrl profile.linkedinUrl profile.githubUrl " +
      "profile.preferredJobTypes profile.primaryCategory " +
      "company.name company.logo company.industry company.website",
  );

  if (!user) {
    return ApiResponse.notFound(res, "User not found");
  }

  return ApiResponse.success(
    res,
    200,
    "Public profile retrieved successfully",
    {
      profile: user,
    },
  );
});

/**
 * PATCH /api/users/me/professions
 * Update the current user's saved professions (multi-select interests used to
 * personalize their default job feed).
 */
const updateProfessions = asyncHandler(async (req, res) => {
  const { professions } = req.body;

  if (!Array.isArray(professions)) {
    return ApiResponse.badRequest(res, "professions must be an array");
  }

  const invalid = professions.filter((p) => !PROFESSIONS.includes(p));
  if (invalid.length > 0) {
    return ApiResponse.badRequest(
      res,
      `Invalid professions: ${invalid.join(", ")}`,
    );
  }

  const user = await User.findById(req.userId);

  if (!user) {
    return ApiResponse.notFound(res, "User not found");
  }

  user.professions = [...new Set(professions)];
  await user.save();

  return ApiResponse.success(res, 200, "Professions updated successfully", {
    professions: user.professions,
  });
});

/**
 * PUT /api/users/profile
 * Update user profile
 */
const updateProfile = asyncHandler(async (req, res) => {
  const { firstName, lastName, phone } = req.body;

  const user = await User.findById(req.userId);

  if (!user) {
    return ApiResponse.notFound(res, "User not found");
  }

  // Update basic info
  if (firstName !== undefined) user.firstName = firstName;
  if (lastName !== undefined) user.lastName = lastName;
  if (phone !== undefined) user.phone = phone;

  await user.save();

  user.password = undefined;

  return ApiResponse.success(res, 200, "Profile updated successfully", {
    user,
  });
});

/**
 * PUT /api/users/jobseeker-profile
 * Update job seeker profile
 */
const updateJobSeekerProfile = asyncHandler(async (req, res) => {
  const user = await User.findById(req.userId);

  if (!user) {
    return ApiResponse.notFound(res, "User not found");
  }

  if (user.role !== "jobseeker") {
    return ApiResponse.forbidden(
      res,
      "Only job seekers can update job seeker profile",
    );
  }

  const {
    headline,
    skills,
    experience,
    education,
    portfolioUrl,
    linkedinUrl,
    githubUrl,
    preferredJobTypes,
    preferredLocations,
    expectedSalary,
    primaryCategory,
  } = req.body;

  // Update job seeker specific fields
  if (headline !== undefined) user.profile.headline = headline;
  if (skills !== undefined) user.profile.skills = skills;
  if (experience !== undefined) user.profile.experience = experience;
  if (education !== undefined) user.profile.education = education;
  if (portfolioUrl !== undefined) user.profile.portfolioUrl = portfolioUrl;
  if (linkedinUrl !== undefined) user.profile.linkedinUrl = linkedinUrl;
  if (githubUrl !== undefined) user.profile.githubUrl = githubUrl;
  if (preferredJobTypes !== undefined)
    user.profile.preferredJobTypes = preferredJobTypes;
  if (preferredLocations !== undefined)
    user.profile.preferredLocations = preferredLocations;
  if (expectedSalary !== undefined)
    user.profile.expectedSalary = expectedSalary;
  if (primaryCategory !== undefined)
    user.profile.primaryCategory = primaryCategory;

  await user.save();

  user.password = undefined;

  return ApiResponse.success(
    res,
    200,
    "Job seeker profile updated successfully",
    { user },
  );
});

/**
 * PUT /api/users/employer-profile
 * Update employer profile
 */
const updateEmployerProfile = asyncHandler(async (req, res) => {
  const user = await User.findById(req.userId);

  if (!user) {
    return ApiResponse.notFound(res, "User not found");
  }

  if (user.role !== "employer") {
    return ApiResponse.forbidden(
      res,
      "Only employers can update employer profile",
    );
  }

  const {
    name,
    industry,
    companySize,
    website,
    description,
    foundedYear,
    location,
  } = req.body;

  // Update employer specific fields
  if (name !== undefined) user.company.name = name;
  if (industry !== undefined) user.company.industry = industry;
  if (companySize !== undefined) user.company.companySize = companySize;
  if (website !== undefined) user.company.website = website;
  if (description !== undefined) user.company.description = description;
  if (foundedYear !== undefined) user.company.foundedYear = foundedYear;
  if (location !== undefined) user.company.location = location;

  await user.save();

  user.password = undefined;

  return ApiResponse.success(
    res,
    200,
    "Employer profile updated successfully",
    { user },
  );
});

/**
 * PUT /api/users/notification-settings
 * Update notification settings
 */
const updateNotificationSettings = asyncHandler(async (req, res) => {
  const { email, push } = req.body;

  const user = await User.findById(req.userId);

  if (!user) {
    return ApiResponse.notFound(res, "User not found");
  }

  if (email) {
    user.notificationSettings.email = {
      ...user.notificationSettings.email,
      ...email,
    };
  }

  if (push) {
    user.notificationSettings.push = {
      ...user.notificationSettings.push,
      ...push,
    };
  }

  await user.save();

  user.password = undefined;

  return ApiResponse.success(
    res,
    200,
    "Notification settings updated successfully",
    {
      notificationSettings: user.notificationSettings,
    },
  );
});

/**
 * PUT /api/users/avatar
 * Upload / replace user avatar
 */
const updateAvatar = asyncHandler(async (req, res) => {
  const user = await User.findById(req.userId).select("+avatarKey");

  if (!user) {
    return ApiResponse.notFound(res, "User not found");
  }

  if (!req.file) {
    return ApiResponse.badRequest(res, "No avatar file provided");
  }

  // Actually upload the received file to S3. This used to only generate a
  // presigned upload URL and never use it — the file itself was never sent
  // anywhere, only a URL pointing at an object that didn't exist got saved.
  const { fileKey, publicUrl } = await uploadFileBuffer(
    req.file.buffer,
    req.file.originalname,
    req.file.mimetype,
    "avatars",
    req,
  );

  // Delete the old avatar from storage if one exists (older rows only have the address, so recover the key from it)
  const oldAvatarKey = user.avatarKey || keyFromUrl(user.avatar);
  if (oldAvatarKey) {
    await deleteFileByKey(oldAvatarKey).catch(() => {});
  }

  user.avatar = publicUrl;
  user.avatarKey = fileKey;
  await user.save();

  user.password = undefined;

  return ApiResponse.success(res, 200, "Avatar updated successfully", { user });
});

/**
 * PUT /api/users/resume
 * Upload / replace job seeker resume
 */
const updateResume = asyncHandler(async (req, res) => {
  const user = await User.findById(req.userId);

  if (!user) {
    return ApiResponse.notFound(res, "User not found");
  }

  if (user.role !== "jobseeker") {
    return ApiResponse.forbidden(res, "Only job seekers can upload a resume");
  }

  if (!req.file) {
    return ApiResponse.badRequest(res, "No resume file provided");
  }

  // Actually upload the received file to S3 (see updateAvatar above for why
  // this replaced the old generateUploadUrl-only call).
  const { fileKey, publicUrl } = await uploadFileBuffer(
    req.file.buffer,
    req.file.originalname,
    req.file.mimetype,
    "resumes",
    req,
  );

  // Delete the old resume from storage if one exists
  const oldResumeKey = user.profile?.resume?.fileKey || keyFromUrl(user.profile?.resume?.url);
  if (oldResumeKey) {
    await deleteFileByKey(oldResumeKey).catch(() => {});
  }

  // The bucket is private, so this address is not a direct link: the resume is opened
  // through GET /api/users/me/resume-link (owner) or the employer unlock flow.
  user.profile.resume = {
    url: publicUrl,
    fileKey,
    fileName: req.file.originalname,
    uploadedAt: new Date(),
  };
  await user.save();

  user.password = undefined;

  return ApiResponse.success(res, 200, "Resume uploaded successfully", {
    resume: user.profile.resume,
  });
});

/**
 * GET /api/users/me/resume-link?download=1
 * A short-lived link to the signed-in job seeker's own resume. The bucket is private,
 * so this is how the file is opened (view in the browser, or download with ?download=1).
 */
const getMyResumeLink = asyncHandler(async (req, res) => {
  const user = await User.findById(req.userId).select("firstName lastName profile.resume");
  const resume = user?.profile?.resume;
  const key = [resume?.fileKey, keyFromUrl(resume?.url)].find(isResumeKey);

  if (!key) {
    return ApiResponse.notFound(res, "You haven't uploaded a resume yet");
  }

  const download = ["1", "true"].includes(String(req.query.download));
  const ext = (key.match(/\.[A-Za-z0-9]{2,5}$/) || [""])[0];
  const url = await generateAccessUrl(key, 300, {
    filename: resume.fileName || `${user.firstName || "my"}-${user.lastName || "resume"}${ext}`.replace(/\s+/g, "-"),
    download,
  });

  return ApiResponse.success(res, 200, "Resume link created", { url, expiresIn: 300 });
});

/**
 * PUT /api/users/company-logo
 * Upload / replace company logo
 */
const updateCompanyLogo = asyncHandler(async (req, res) => {
  const user = await User.findById(req.userId);

  if (!user) {
    return ApiResponse.notFound(res, "User not found");
  }

  if (user.role !== "employer") {
    return ApiResponse.forbidden(
      res,
      "Only employers can upload a company logo",
    );
  }

  if (!req.file) {
    return ApiResponse.badRequest(res, "No logo file provided");
  }

  // Actually upload the received file to S3 (see updateAvatar above for why
  // this replaced the old generateUploadUrl-only call).
  const { fileKey, publicUrl } = await uploadFileBuffer(
    req.file.buffer,
    req.file.originalname,
    req.file.mimetype,
    "company-logos",
    req,
  );

  // Delete the old logo from storage if one exists
  const oldLogoKey = user.company?.logo?.fileKey || keyFromUrl(user.company?.logo?.url);
  if (oldLogoKey) {
    await deleteFileByKey(oldLogoKey).catch(() => {});
  }

  user.company.logo = { url: publicUrl, fileKey };
  await user.save();

  user.password = undefined;

  return ApiResponse.success(res, 200, "Company logo updated successfully", {
    logo: user.company.logo,
  });
});
/**
 * DELETE /api/users/avatar
 * Delete user avatar
 */
const deleteAvatar = asyncHandler(async (req, res) => {
  const user = await User.findById(req.userId).select("+avatarKey");

  if (!user) {
    return ApiResponse.notFound(res, "User not found");
  }

  if (user.avatar) {
    // Remove the stored file. The key is ours, so no URL/host check is needed
    // (the old check only matched amazonaws.com and silently skipped every other host).
    const storedKey = user.avatarKey || keyFromUrl(user.avatar);
    if (storedKey) {
      await deleteFileByKey(storedKey).catch(() => {});
    }

    user.avatar = null;
    user.avatarKey = null;
    await user.save();
  }

  user.password = undefined;

  return ApiResponse.success(res, 200, "Avatar deleted successfully", { user });
});

/**
 * DELETE /api/users/account
 * Delete user account
 */
const deleteAccount = asyncHandler(async (req, res) => {
  const { password } = req.body;

  const user = await User.findById(req.userId).select("+password");

  if (!user) {
    return ApiResponse.notFound(res, "User not found");
  }

  // Verify password
  const isPasswordValid = await user.comparePassword(password);
  if (!isPasswordValid) {
    return ApiResponse.unauthorized(res, "Invalid password");
  }

  // Soft delete
  user.isDeleted = true;
  user.isActive = false;
  user.deletedAt = new Date();
  user.email = `${user.email}-deleted-${Date.now()}`;
  await user.save();

  return ApiResponse.success(res, 200, "Account deleted successfully");
});

/**
 * POST /api/users/account/permanent
 * On-demand permanent account deletion for verified erasure requests.
 * Requires the account password. Bypasses the soft-delete grace period and
 * immediately removes the user and their dependent records. Irreversible.
 */
const deleteAccountPermanent = asyncHandler(async (req, res) => {
  const { password } = req.body;

  const user = await User.findById(req.userId).select("+password");

  if (!user) {
    return ApiResponse.notFound(res, "User not found");
  }

  const isPasswordValid = await user.comparePassword(password);
  if (!isPasswordValid) {
    return ApiResponse.unauthorized(res, "Invalid password");
  }

  await purgeUser(user);

  return ApiResponse.success(res, 200, "Account permanently deleted");
});

/**
 * DELETE /api/admin/users/:userId/account
 * Admin-triggered immediate hard-delete of a user's account and dependent
 * records, for verified erasure requests. Irreversible and bypasses the
 * soft-delete grace period.
 */
const hardDeleteUser = asyncHandler(async (req, res) => {
  const { userId } = req.params;

  const target = await User.findById(userId).select("role");

  if (!target) {
    return ApiResponse.notFound(res, "User not found");
  }

  if (target.role === "admin") {
    return ApiResponse.forbidden(
      res,
      "Admin accounts cannot be permanently deleted",
    );
  }

  await purgeUser(userId);

  return ApiResponse.success(res, 200, "Account permanently deleted");
});

module.exports = {
  getUserById,
  getPublicProfile,
  updateProfile,
  updateProfessions,
  updateJobSeekerProfile,
  updateEmployerProfile,
  updateNotificationSettings,
  updateAvatar,
  updateResume,
  getMyResumeLink,
  updateCompanyLogo,
  deleteAvatar,
  deleteAccount,
  deleteAccountPermanent,
  hardDeleteUser,
};
