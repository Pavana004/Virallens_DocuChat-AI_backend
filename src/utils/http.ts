import type { NextFunction, Request, RequestHandler, Response } from 'express';

/** Consistent success envelope: { success: true, data } */
export function ok<T>(res: Response, data: T, status = 200): void {
  res.status(status).json({ success: true, data });
}

/** Lets async handlers throw; Express 4 does not catch rejected promises on its own. */
export const asyncHandler =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    fn(req, res, next).catch(next);
  };
