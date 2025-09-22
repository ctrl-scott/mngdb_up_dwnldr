/**
*ChatGPT link: https://chatgpt.com/share/68d0082e-9ca4-800c-b365-ca4aee2175d6
 * mongo_server.js
 *
 * A verbose, self-contained Express server for uploading and downloading PDF files
 * to/from MongoDB using GridFS, with CORS enabled and a static frontend served
 * from the local "public" directory.
 *
 * Major features:
 * 1) ES Module compatible __dirname resolution (robust on macOS paths with spaces).
 * 2) CORS enabled for all origins (you can restrict if desired).
 * 3) Static file serving from ./public (so your frontend can live there).
 * 4) GET /    -> serves public/mongo_index.html (explicit file path).
 * 5) POST /upload (multipart/form-data; field name "file") -> streams to GridFS.
 * 6) GET  /download/:id -> streams a file from GridFS by ObjectId with correct headers.
 * 7) GET  /files -> lists files stored in the GridFS bucket (ids, names, sizes, dates).
 * 8) GET  /health -> simple readiness/liveness check.
 *
 * Notes on design choices:
 * - This creates a NEW MongoDB client per request via connectToMongo() to match your
 *   prior structure. For higher throughput, one could share a singleton client, but
 *   the per-request pattern is kept here to remain faithful to your original design.
 * - Multer is configured with in-memory storage to match your original code. This is
 *   appropriate for moderate file sizes; for large files you may prefer streaming directly
 *   from the request to GridFS without buffering the entire file in memory.
 * - On download, we first look up the file document to set headers (filename, content type).
 * - All errors attempt to provide clear HTTP responses and always close the Mongo client.
 */

/* ----------------------------- Imports (ESM) ------------------------------ */

import express from 'express';
import { MongoClient, GridFSBucket, ObjectId } from 'mongodb'; // <-- Include ObjectId (critical fix)
import multer from 'multer';
import fs from 'fs';                  // Intentionally retained per your request (even if unused)
import path from 'path';
import cors from 'cors';
import { fileURLToPath } from 'url';  // Robust __dirname for ES Modules (handles spaces, etc.)

/* --------------------------- App Configuration ---------------------------- */

const app = express();

/**
 * Port configuration
 * - 9080 matches your original code.
 * - You can override via environment variable if desired.
 */
const port = process.env.PORT ? Number(process.env.PORT) : 9080;

/**
 * MongoDB connection parameters
 * - uri: local default
 * - dbName: "pdfs" (matches your original)
 * - bucketName: "pdfs" (GridFS keeps two collections: pdfs.files and pdfs.chunks)
 */
const uri = process.env.MONGO_URI || 'mongodb://localhost:27017';
const dbName = process.env.MONGO_DB  || 'pdfs';
const bucketName = process.env.MONGO_BUCKET || 'pdfs';

/**
 * Enable CORS for all routes and origins (your original behavior).
 * You can restrict the origin if needed, e.g.:
 * app.use(cors({ origin: 'http://localhost:3000' }));
 */
app.use(cors());

/**
 * Express JSON/urlencoded body parsers are not strictly required for file upload,
 * because Multer handles multipart/form-data. They are harmless to include, and
 * useful if you later post JSON to other endpoints.
 */
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

/* -------------------------- __dirname (ES Modules) ------------------------ */

/**
 * Robust __dirname equivalent for ES Modules:
 * - fileURLToPath handles URL-encoded characters and platform differences.
 * - This is preferred over new URL(import.meta.url).pathname for cross-platform correctness.
 */
const __filename = fileURLToPath(import.meta.url);
const __dirname  = path.dirname(__filename);

/* ----------------------------- Static Assets ------------------------------ */

/**
 * Serve static files from the "public" directory.
 * - This exposes /public/* assets under the root path.
 */
app.use(express.static(path.join(__dirname, 'public')));

/**
 * Route GET / to public/mongo_index.html explicitly.
 * - Your original code tried to serve mongo_index.html from root; here we point
 *   it directly to the file in the "public" directory.
 */
app.get('/', (req, res) => {
  const indexPath = path.join(__dirname, '/', 'mongo_index.html');
  res.sendFile(indexPath);
});

/* --------------------------- MongoDB Connection --------------------------- */

/**
 * Connects to MongoDB and returns a connected client.
 * - Matches your original pattern of per-request clients.
 * - Caller is responsible for calling client.close().
 */
async function connectToMongo() {
  const client = new MongoClient(uri, {
    // Optional tuning. Keep simple to mirror your original intent.
    // maxPoolSize: 10,
    // connectTimeoutMS: 10000,
    // serverSelectionTimeoutMS: 10000,
  });
  await client.connect();
  return client;
}

/* ----------------------------- Multer Upload ------------------------------ */

/**
 * Multer memory storage keeps uploaded file in RAM as Buffer.
 * - Field name is expected to be "file".
 * - For larger files, consider streaming to GridFS directly to avoid memory spikes.
 */
const storage = multer.memoryStorage();
const upload = multer({
  storage,
  // You may enforce file size or basic type checks here if desired:
  // limits: { fileSize: 50 * 1024 * 1024 }, // 50 MB
  // fileFilter: (req, file, cb) => {
  //   if (file.mimetype === 'application/pdf') cb(null, true);
  //   else cb(new Error('Only PDF files are allowed'), false);
  // }
});

/* --------------------------------- Routes -------------------------------- */

/**
 * Health endpoint for readiness/liveness checks.
 */
app.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok', timestamp: new Date().toISOString() });
});

/**
 * POST /upload
 * - Expects multipart/form-data with field name "file".
 * - Streams the in-memory Buffer to GridFS.
 * - Responds with { fileId } upon success.
 */
app.post('/upload', upload.single('file'), async (req, res) => {
  // Validate presence of file
  if (!req.file) {
    res.status(400).json({ error: 'No file provided. Expecting field name "file".' });
    return;
  }

  // Optional: Warn if not a PDF. We will still store it, but you can enforce if you wish.
  const inferredContentType = req.file.mimetype || 'application/octet-stream';
  const originalName = req.file.originalname || 'unnamed-file';

  let client;
  try {
    client = await connectToMongo();
    const db = client.db(dbName);
    const bucket = new GridFSBucket(db, { bucketName });

    // Open an upload stream with filename and metadata (including contentType).
    const uploadStream = bucket.openUploadStream(originalName, {
      metadata: {
        // You can place arbitrary metadata here (user ids, tags, etc.)
        uploadedAt: new Date(),
      },
      contentType: inferredContentType, // Not a standard GridFS option, but driver stores it on the files doc
    });

    // Write the buffer and end the stream
    uploadStream.write(req.file.buffer);
    uploadStream.end();

    uploadStream.on('finish', () => {
      res.status(200).json({
        message: 'File uploaded successfully',
        fileId: uploadStream.id,            // This is the MongoDB ObjectId of the file
        filename: originalName,
        contentType: inferredContentType,
      });
      client.close();
    });

    uploadStream.on('error', (err) => {
      res.status(500).json({ error: 'Error uploading file', details: String(err) });
      client.close();
    });
  } catch (err) {
    if (client) {
      try { await client.close(); } catch (_) {}
    }
    res.status(500).json({ error: 'Server error during upload', details: String(err) });
  }
});

/**
 * GET /download/:id
 * - Streams a file back by its GridFS _id (ObjectId) with appropriate headers.
 * - Fixes the prior bug: use new ObjectId(id) instead of MongoClient.ObjectId.
 * - Sets Content-Type and Content-Disposition so browsers handle as a PDF download
 *   (or inline if you change the disposition).
 */
app.get('/download/:id', async (req, res) => {
  let client;
  try {
    client = await connectToMongo();
    const db = client.db(dbName);
    const bucket = new GridFSBucket(db, { bucketName });

    // Convert path param to ObjectId; invalid ids will throw.
    const fileId = new ObjectId(req.params.id);

    // Lookup file document in <bucketName>.files to obtain filename/contentType.
    const files = await db.collection(`${bucketName}.files`).find({ _id: fileId }).toArray();
    if (files.length === 0) {
      res.status(404).json({ error: 'File not found' });
      await client.close();
      return;
    }

    const fileDoc = files[0];

    // Prefer the stored contentType. Fallback to application/pdf for your use case.
    const contentType =
      fileDoc.contentType ||
      (fileDoc.metadata && fileDoc.metadata.contentType) ||
      'application/pdf';

    // Use the original filename for Content-Disposition
    const downloadName = fileDoc.filename || `${fileId.toString()}.pdf`;

    // Set headers BEFORE piping
    res.set({
      'Content-Type': contentType,
      // You can switch "attachment" to "inline" if you prefer browser preview behavior:
      // 'Content-Disposition': `inline; filename="${downloadName}"`
      'Content-Disposition': `attachment; filename="${downloadName}"`,
      // Strongly recommended for binary streaming
      'Accept-Ranges': 'bytes',
      // Optional cache control; adjust for your deployment needs
      'Cache-Control': 'no-store',
    });

    const downloadStream = bucket.openDownloadStream(fileId);
    downloadStream.pipe(res);

    downloadStream.on('error', async (err) => {
      // Typical causes: missing chunks or network interruptions
      // If headers were already sent, Express will handle termination on its own.
      if (!res.headersSent) {
        res.status(500).json({ error: 'Error streaming file', details: String(err) });
      }
      await client.close();
    });

    downloadStream.on('end', async () => {
      // Close the client after the stream completes
      await client.close();
    });
  } catch (err) {
    // Handle invalid ObjectId and general failures
    if (!res.headersSent) {
      const isCastError = /Argument passed in must be a string of 12 bytes|invalid hex/.test(String(err));
      res.status(isCastError ? 400 : 500).json({
        error: isCastError ? 'Invalid file ID' : 'Server error during download',
        details: String(err),
      });
    }
    // Ensure client closure
    // (if connectToMongo failed, client may be undefined)
    try { if (client) await client.close(); } catch (_) {}
  }
});

/**
 * GET /files
 * - Returns a listing of files stored in the GridFS bucket.
 * - Useful for surfacing available file IDs and names to your frontend without opening the DB shell.
 */
app.get('/files', async (req, res) => {
  let client;
  try {
    client = await connectToMongo();
    const db = client.db(dbName);

    // Query the <bucketName>.files collection for summary information
    const cursor = db.collection(`${bucketName}.files`).find({}, {
      projection: {
        _id: 1,
        filename: 1,
        length: 1,
        uploadDate: 1,
        contentType: 1,
        metadata: 1,
      }
    }).sort({ uploadDate: -1 });

    const files = await cursor.toArray();

    // Normalize response shape
    const response = files.map(f => ({
      fileId: f._id,                            // MongoDB ObjectId
      filename: f.filename,
      length: f.length,                         // bytes
      uploadDate: f.uploadDate,
      contentType: f.contentType || (f.metadata && f.metadata.contentType) || null,
      metadata: f.metadata || null,
    }));

    res.status(200).json({ files: response });
    await client.close();
  } catch (err) {
    if (client) {
      try { await client.close(); } catch (_) {}
    }
    res.status(500).json({ error: 'Error listing files', details: String(err) });
  }
});

/* ------------------------------ Start Server ------------------------------ */

app.listen(port, () => {
  console.log(`Server is running on http://localhost:${port}`);
  console.log(`Static files served from: ${path.join(__dirname, 'public')}`);
  console.log(`MongoDB URI: ${uri}, DB: ${dbName}, GridFS bucket: ${bucketName}`);
});
