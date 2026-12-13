export function notFound(req, res, next) {
  const error = new Error(`Route not found: ${req.method} ${req.originalUrl}`);
  error.statusCode = 404;
  error.code = 'ROUTE_NOT_FOUND';
  next(error);
}

export function errorHandler(error, req, res, next) {
  const statusCode = error.statusCode ?? 500;

  if (statusCode >= 500) {
    console.error(error);
  }

  res.status(statusCode).json({
    success: false,
    error: {
      code: error.code ?? 'INTERNAL_SERVER_ERROR',
      message:
      statusCode >= 500
    ? process.env.NODE_ENV === 'production'
      ? 'Something went wrong.'
      : `Something went wrong: ${error.name}: ${error.message}`
    : error.message,
      details: error.details ?? null,
      requestId: req.requestId ?? null,
    },
  });
}
