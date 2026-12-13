/** Validate selected Express request sections with a Zod schema. */
export const validateRequest = (schema, targets = ["body"]) => (req, res, next) => {
  const values = Object.fromEntries(targets.map((target) => [target, req[target] ?? {}]));
  const result = schema.safeParse(values);

  if (!result.success) {
    return res.status(400).json({
      success: false,
      message: "Request validation failed.",
      errors: result.error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    });
  }

  for (const target of targets) {
    // Express 5 exposes req.query through a getter; define an own parsed value
    // so downstream handlers consistently receive Zod's normalized output.
    Object.defineProperty(req, target, { configurable: true, enumerable: true, writable: true, value: result.data[target] });
  }
  return next();
};
