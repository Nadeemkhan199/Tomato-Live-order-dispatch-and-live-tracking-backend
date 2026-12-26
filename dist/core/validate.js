"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.validateBody = validateBody;
exports.validateParams = validateParams;
exports.validateQuery = validateQuery;
exports.formatZodIssues = format;
const zod_1 = require("zod");
function format(err) {
    return err.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
}
function validateBody(schema) {
    return (req, _res, next) => {
        const result = schema.safeParse(req.body);
        if (!result.success) {
            return next(new zod_1.ZodError(result.error.issues));
        }
        req.body = result.data;
        next();
    };
}
function validateParams(schema) {
    return (req, _res, next) => {
        const result = schema.safeParse(req.params);
        if (!result.success) {
            return next(new zod_1.ZodError(result.error.issues));
        }
        // Express params are readonly-ish; assign casted values.
        req.params = result.data;
        next();
    };
}
function validateQuery(schema) {
    return (req, res, next) => {
        const result = schema.safeParse(req.query);
        if (!result.success) {
            return next(new zod_1.ZodError(result.error.issues));
        }
        res.locals.query = result.data;
        next();
    };
}
//# sourceMappingURL=validate.js.map