import multer from 'multer';
import { MAX_FILE_BYTES } from '../config/env.js';
import { ApiError } from '../utils/apiError.js';

// Memory storage: the file is validated, hashed and processed before anything is persisted.
export const pdfUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_BYTES, files: 1, fields: 5 },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype !== 'application/pdf') {
      cb(new ApiError(415, 'UNSUPPORTED_FILE_TYPE', 'Only PDF files are supported.'));
      return;
    }
    cb(null, true);
  },
}).single('file');
