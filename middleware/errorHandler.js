/**
 * Global Error Handler Middleware
 * Catches and formats errors consistently across the application
 */

const ApiResponse = require('../utils/apiResponse');

/**
 * Handle Mongoose validation errors
 */
const handleValidationError = (error) => {
  const errors = {};
  
  if (error.errors) {
    Object.keys(error.errors).forEach((key) => {
      errors[key] = error.errors[key].message;
    });
  }
  
  return {
    statusCode: 422,
    message: 'Validation failed',
    errors,
  };
};

/**
 * Handle Mongoose duplicate key errors
 */
const handleDuplicateKeyError = (error) => {
  // keyPattern can be missing on some driver errors, so don't assume it exists.
  const field = Object.keys(error.keyPattern || error.keyValue || {})[0] || 'value';

  // The submitted value is deliberately NOT echoed back: "email x already exists" lets anyone check
  // whether a particular person has an account.
  return {
    statusCode: 409,
    message: `This ${field} is already in use`,
    errors: { [field]: `This ${field} is already in use` },
  };
};

/**
 * Handle Mongoose cast errors (invalid ObjectId)
 */
const handleCastError = (error) => {
  return {
    statusCode: 400,
    message: 'Invalid ID format',
    errors: { [error.path]: 'Invalid ID format' },
  };
};

/**
 * Handle JWT errors
 */
const handleJWTError = () => {
  return {
    statusCode: 401,
    message: 'Invalid token. Please log in again.',
  };
};

/**
 * Handle JWT expired error
 */
const handleJWTExpiredError = () => {
  return {
    statusCode: 401,
    message: 'Token expired. Please log in again.',
  };
};

/**
 * Global error handler
 */
const errorHandler = (err, req, res, next) => {
  let error = { ...err };
  error.message = err.message;
  error.statusCode = err.statusCode || 500;

  // Log full error details server-side for debugging
  console.error('Error:', {
    message: err.message,
    stack: err.stack,
    statusCode: err.statusCode,
    url: req.originalUrl,
    method: req.method,
    ip: req.ip,
  });

  // Mongoose validation error
  if (err.name === 'ValidationError') {
    const validationError = handleValidationError(err);
    error = { ...error, ...validationError };
  }

  // Mongoose duplicate key error
  if (err.code === 11000) {
    const duplicateError = handleDuplicateKeyError(err);
    error = { ...error, ...duplicateError };
  }

  // Mongoose cast error
  if (err.name === 'CastError') {
    const castError = handleCastError(err);
    error = { ...error, ...castError };
  }

  // JWT errors
  if (err.name === 'JsonWebTokenError') {
    const jwtError = handleJWTError();
    error = { ...error, ...jwtError };
  }

  if (err.name === 'TokenExpiredError') {
    const jwtExpiredError = handleJWTExpiredError();
    error = { ...error, ...jwtExpiredError };
  }

  // In production, hide internal/stack details from the client response,
  // but preserve the original message for operational errors (4xx) since
  // those are expected and user-facing (e.g. "Invalid OTP", "User not found").
  // Only blank 5xx messages — those may contain internal implementation details.
  if (process.env.NODE_ENV === 'production' && error.statusCode >= 500) {
    error.message = 'An unexpected error occurred. Please try again later.';
  }

  // Send error response (no stack traces in client response)
  if (error.errors) {
    return ApiResponse.validationError(res, error.message, error.errors);
  }
  
  return ApiResponse.error(res, error.statusCode, error.message);
};

/**
 * 404 Not Found handler
 */
const notFound = (req, res, next) => {
  const error = new Error(`Not Found - ${req.originalUrl}`);
  error.statusCode = 404;
  next(error);
};

module.exports = { errorHandler, notFound };
