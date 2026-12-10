/**
 * Job Controller
 * Handles job posting, updating, and retrieval
 */

const asyncHandler = require('../utils/asyncHandler');
const ApiResponse = require('../utils/apiResponse');
const { Job, Application } = require('../models');
const PROFESSIONS = require('../constants/professions');
// Alias the imported service function to avoid naming conflicts with the controller
const { getAllJobs: fetchExternalJobs } = require('../services/jobSourcingService');
const { notifyMatchingJobSeekers } = require('../services/jobAlertService');
const { parsePagination, toNonNegativeInt } = require('../utils/pagination');

/**
 * POST /api/jobs
 * Create a new job posting (employer only)
 */
const createJob = asyncHandler(async (req, res) => {
  const {
    title,
    description,
    location,
    jobType,
    profession,
    category,
    salary,
    skills,
    requirements,
    benefits,
    experienceLevel,
    educationLevel,
    applicationDeadline,
  } = req.body;

  const job = await Job.create({
    employer: req.userId,
    title,
    description,
    location,
    jobType,
    profession,
    category,
    salary,
    skills,
    requirements,
    benefits,
    experienceLevel,
    educationLevel,
    applicationDeadline,
  });

  // Fire-and-forget: a job posting with many profession-followers could
  // mean dozens of emails to send. The employer's "job created" response
  // must not wait on that — notifyMatchingJobSeekers has its own internal
  // error handling, so a failure here only logs, it never surfaces to
  // this request.
  notifyMatchingJobSeekers({ ...job.toObject(), companyName: req.user?.company?.name }).catch((err) =>
    console.error('Job alert trigger failed:', err.message),
  );

  return ApiResponse.created(res, 'Job created successfully', { job });
});

/**
 * GET /api/jobs
 * Get all jobs with filters and pagination
 */
const getAllJobs = asyncHandler(async (req, res) => {
  const {
    keywords,
    location,
    jobType,
    professions,
    category,
    minSalary,
    maxSalary,
    experienceLevel,
    remote,
    page,
    limit,
    sortBy = 'createdAt',
    sortOrder = 'desc',
  } = req.query;

  // Build query
  const query = { isActive: true, isDeleted: false };

  // Escape special regex characters to prevent MongoDB errors on inputs like "c++" or "(developer)"
  const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  // Keyword search
  if (keywords) {
    const safeKeywords = escapeRegex(keywords);
    query.$or = [
      { title: { $regex: safeKeywords, $options: 'i' } },
      { description: { $regex: safeKeywords, $options: 'i' } },
      { skills: { $regex: safeKeywords, $options: 'i' } },
    ];
  }

  // Location filter
  if (location) {
    query.location = { $regex: escapeRegex(location), $options: 'i' };
  }

  // Job type filter
  if (jobType) {
    query.jobType = jobType;
  }

  // Profession filter — comma-separated list of taxonomy values. Invalid
  // values are ignored so a stale/bad param still returns the general feed.
  if (professions) {
    const wanted = professions
      .split(',')
      .map((p) => p.trim())
      .filter((p) => PROFESSIONS.includes(p));
    if (wanted.length > 0) {
      query.profession = { $in: wanted };
    }
  }

  // Category filter
  if (category) {
    query.category = category;
  }

  // Salary range filter — build each side independently to avoid an empty
  // object match on salary.min when only maxSalary is provided
  // Only real, non-negative whole numbers are used ("abc" or "-5" would otherwise break or empty the search)
  if (toNonNegativeInt(minSalary) !== null) {
    query['salary.min'] = { $gte: toNonNegativeInt(minSalary) };
  }
  if (toNonNegativeInt(maxSalary) !== null) {
    query['salary.max'] = { $lte: toNonNegativeInt(maxSalary) };
  }

  // Experience level filter
  if (experienceLevel) {
    query.experienceLevel = experienceLevel;
  }

  // Remote filter
  if (remote === 'true') {
    const remoteConditions = [
      { jobType: 'Remote' },
      { jobType: 'Hybrid' },
      { location: { $regex: 'remote', $options: 'i' } },
    ];

    if (query.$or) {
      // Combine with existing keyword $or instead of overwriting it
      query.$and = [{ $or: query.$or }, { $or: remoteConditions }];
      delete query.$or;
    } else {
      query.$or = remoteConditions;
    }
  }

  // Sort options
  const sort = {};
  sort[sortBy] = sortOrder === 'asc' ? 1 : -1;

  // Pagination
  const { page: pageNum, limit: limitNum, skip } = parsePagination({ page, limit }, { defaultLimit: 6, maxLimit: 50 });

  const jobs = await Job.find(query)
    .populate('employer', 'firstName lastName company.name company.logo')
    .sort(sort)
    .skip(skip)
    .limit(limitNum);

  const total = await Job.countDocuments(query);

  return ApiResponse.success(res, 200, 'Jobs retrieved successfully', {
    jobs,
    pagination: {
      page: pageNum,
      limit: limitNum,
      total,
      totalPages: Math.ceil(total / limitNum),
    },
  });
});

/**
 * GET /api/jobs/:jobId
 * Get job by ID (handles both MongoDB ObjectIds and external job IDs)
 */
const getJobById = asyncHandler(async (req, res) => {
  const { jobId } = req.params;

  // Check if jobId is a valid MongoDB ObjectId (24 hex chars)
  const isValidObjectId = /^[0-9a-fA-F]{24}$/.test(jobId);

  if (isValidObjectId) {
    // Query MongoDB Job collection
    const job = await Job.findById(jobId).populate('employer', 'firstName lastName company.name company.logo');

    if (!job) {
      return ApiResponse.notFound(res, 'Job not found');
    }

    // Check if job is active
    if (!job.isActive || job.isDeleted) {
      return ApiResponse.notFound(res, 'Job not available');
    }

    return ApiResponse.success(res, 200, 'Job retrieved successfully', { job });
  } else {
    // Assume it's an external job ID (numeric string from Adzuna API)
    // Query external job service using the aliased function name
    try {
      const externalJobs = await fetchExternalJobs({ page: 1, limit: 100 }, ['adzuna', 'findwork', 'remotive', 'arbeitnow']);
      const externalJob = externalJobs.find(job => job.id === jobId || job._id === jobId);

      if (!externalJob) {
        return ApiResponse.notFound(res, 'Job not found');
      }

      return ApiResponse.success(res, 200, 'Job retrieved successfully', { job: externalJob });
    } catch (error) {
      console.error('Error fetching external job:', error);
      return ApiResponse.notFound(res, 'Job not found');
    }
  }
});

/**
 * PUT /api/jobs/:jobId
 * Update job (employer only)
 */
const updateJob = asyncHandler(async (req, res) => {
  const { jobId } = req.params;

  const job = await Job.findById(jobId);

  if (!job) {
    return ApiResponse.notFound(res, 'Job not found');
  }

  // Check if user is the employer
  if (job.employer.toString() !== req.userId) {
    return ApiResponse.forbidden(res, 'You can only update your own jobs');
  }

  const {
    title,
    description,
    location,
    jobType,
    profession,
    category,
    salary,
    skills,
    requirements,
    benefits,
    experienceLevel,
    educationLevel,
    applicationDeadline,
    isActive,
  } = req.body;

  // Update fields
  if (title !== undefined) job.title = title;
  if (description !== undefined) job.description = description;
  if (location !== undefined) job.location = location;
  if (jobType !== undefined) job.jobType = jobType;
  if (profession !== undefined) job.profession = profession;
  if (category !== undefined) job.category = category;
  if (salary !== undefined) job.salary = salary;
  if (skills !== undefined) job.skills = skills;
  if (requirements !== undefined) job.requirements = requirements;
  if (benefits !== undefined) job.benefits = benefits;
  if (experienceLevel !== undefined) job.experienceLevel = experienceLevel;
  if (educationLevel !== undefined) job.educationLevel = educationLevel;
  if (applicationDeadline !== undefined) job.applicationDeadline = applicationDeadline;
  if (isActive !== undefined) job.isActive = isActive;

  await job.save();

  return ApiResponse.success(res, 200, 'Job updated successfully', { job });
});

/**
 * DELETE /api/jobs/:jobId
 * Delete job (employer only)
 */
const deleteJob = asyncHandler(async (req, res) => {
  const { jobId } = req.params;

  const job = await Job.findById(jobId);

  if (!job) {
    return ApiResponse.notFound(res, 'Job not found');
  }

  // Check if user is the employer
  if (job.employer.toString() !== req.userId) {
    return ApiResponse.forbidden(res, 'You can only delete your own jobs');
  }

  // Soft delete
  job.isDeleted = true;
  job.isActive = false;
  await job.save();

  return ApiResponse.success(res, 200, 'Job deleted successfully');
});

/**
 * GET /api/jobs/employer/my-jobs
 * Get all jobs posted by current employer
 */
const getEmployerJobs = asyncHandler(async (req, res) => {
  const { page = 1, limit = 10, status } = req.query;

  const query = { employer: req.userId, isDeleted: false };

  if (status === 'active') {
    query.isActive = true;
  } else if (status === 'inactive') {
    query.isActive = false;
  }

  // Safe pagination — parseInt with explicit radix + fallback prevents NaN in skip/limit
  const { page: pageNum, limit: limitNum, skip } = parsePagination({ page, limit }, { defaultLimit: 10, maxLimit: 50 });

  const jobs = await Job.find(query)
    .sort({ createdAt: -1 })
    .skip(skip)
    .limit(limitNum);

  // Add application counts
  const jobsWithCounts = await Promise.all(
    jobs.map(async (job) => {
      const applicationCount = await Application.countDocuments({ job: job._id });
      const jobObj = job.toObject();
      jobObj.applicationCount = applicationCount;
      return jobObj;
    })
  );

  const total = await Job.countDocuments(query);

  return ApiResponse.success(res, 200, 'Employer jobs retrieved successfully', {
    jobs: jobsWithCounts,
    pagination: {
      page: pageNum,
      limit: limitNum,
      total,
      totalPages: Math.ceil(total / limitNum),
    },
  });
});

/**
 * GET /api/jobs/similar/:jobId
 * Get similar jobs based on category and skills
 */
const getSimilarJobs = asyncHandler(async (req, res) => {
  const { jobId } = req.params;
  const { limit = 5 } = req.query;

  const job = await Job.findById(jobId);

  if (!job) {
    return ApiResponse.notFound(res, 'Job not found');
  }

  // Find similar jobs based on category or skills
  const similarJobs = await Job.find({
    _id: { $ne: jobId },
    isActive: true,
    isDeleted: false,
    $or: [
      { category: job.category },
      { skills: { $in: job.skills } },
    ],
  })
    .populate('employer', 'firstName lastName company.name company.logo')
    .limit(parsePagination({ limit }, { defaultLimit: 5, maxLimit: 20 }).limit);

  return ApiResponse.success(res, 200, 'Similar jobs retrieved successfully', {
    jobs: similarJobs,
  });
});

/**
 * GET /api/jobs/categories
 * Get all job categories
 */
const getCategories = asyncHandler(async (req, res) => {
  const categories = await Job.distinct('category', { isActive: true, isDeleted: false });

  return ApiResponse.success(res, 200, 'Categories retrieved successfully', { categories });
});

/**
 * GET /api/jobs/locations
 * Get all job locations
 */
const getLocations = asyncHandler(async (req, res) => {
  const locations = await Job.distinct('location', { isActive: true, isDeleted: false });

  return ApiResponse.success(res, 200, 'Locations retrieved successfully', { locations });
});

module.exports = {
  createJob,
  getAllJobs,
  getJobById,
  updateJob,
  deleteJob,
  getEmployerJobs,
  getSimilarJobs,
  getCategories,
  getLocations,
};