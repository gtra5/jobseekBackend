/**
 * Assessment Routes
 * Routes for skill assessments.
 */

const express = require('express');
const router = express.Router();
const assessmentController = require('../controllers/assessmentController');
const { authenticate, optionalAuth } = require('../middleware/authMiddleware');
const { isJobSeeker, isEmployerOrAdmin } = require('../middleware/roleMiddleware');

/**
 * @route   GET /api/assessments/categories
 * @desc    List available assessment categories
 * @access  Private (Employer / Admin)
 */
router.get('/categories', optionalAuth, assessmentController.getCategories);

/**
 * @route   GET /api/assessments/my
 * @desc    Return authenticated user's best verified scores
 * @access  Private
 */
router.get('/my', authenticate, assessmentController.getMyResults);

/**
 * @route   GET /api/assessments/search
 * @desc    Search freelancers by verified skill / query, ranked by score
 * @access  Private (Employer / Admin)
 */
// Signed-in employers/admins only: this lists jobseekers' names, photos and skills, so it must never be public.
router.get('/search', authenticate, isEmployerOrAdmin, assessmentController.searchFreelancers);

/**
 * @route   GET /api/assessments/:id
 * @desc    Fetch an assessment's questions for taking
 * @access  Private (Employer / Admin)
 */
router.get('/:id', optionalAuth, assessmentController.getAssessmentById);

/**
 * @route   POST /api/assessments/:id/take
 * @desc    Submit answers and get scored
 * @access  Private (Job Seeker)
 */
router.post('/:id/take', authenticate, isJobSeeker, assessmentController.submitAssessment);

module.exports = router;
