import express from 'express';
import { MongoClient, GridFSBucket, ObjectID } from 'mongodb';
import multer from 'multer';
import fs from 'fs';
import path from 'path';
import cors from 'cors';

const app = express();
const port = 9080;  // You can change the port if needed
const uri = 'mongodb://localhost:27017';
const dbName = 'pdfs'; // Your MongoDB database name

// Enable CORS for all routes and origins (you can customize it to specific origins)
app.use(cors());  // This will allow requests from any origin

// Fix for __dirname in ES Module
const __dirname = path.dirname(new URL(import.meta.url).pathname); // This gives the equivalent of __dirname

// Serve static files (including your 'mongo_index.html') from the 'public' folder
app.use(express.static(path.join(__dirname, 'public')));  // Serve static files from the 'public' directory

// Reroute GET / to GET /mongo_index.html
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, '/', 'mongo_index.html'));
});

// Connect to MongoDB
async function connectToMongo() {
    const client = new MongoClient(uri);
    await client.connect();
    return client;
}

// Multer setup for file uploads (in-memory storage for simplicity)
const storage = multer.memoryStorage();
const upload = multer({ storage: storage });

// Upload a PDF to MongoDB (POST /upload)
app.post('/upload', upload.single('file'), async (req, res) => {
    const client = await connectToMongo();
    const db = client.db(dbName);
    const bucket = new GridFSBucket(db, { bucketName: 'pdfs' });

    const uploadStream = bucket.openUploadStream(req.file.originalname);
    uploadStream.write(req.file.buffer);
    uploadStream.end();

    uploadStream.on('finish', () => {
        res.status(200).json({ message: 'File uploaded successfully', fileId: uploadStream.id });
        client.close();
    });

    uploadStream.on('error', (err) => {
        res.status(500).json({ error: 'Error uploading file', details: err });
        client.close();
    });
});

// Download a file from MongoDB (GET /download/:id)
app.get('/download/:id', async (req, res) => {
    const client = await connectToMongo();
    const db = client.db(dbName);
    const bucket = new GridFSBucket(db, { bucketName: 'pdfs' });

    const fileId = new ObjectId(req.params.id);
   //const downloadStream = bucket.openDownloadStream(new MongoClient.ObjectId(fileId));
    const downloadStream = bucket.openDownloadStream(fileId);

    downloadStream.pipe(res);

    downloadStream.on('end', () => {
        client.close();
    });

    downloadStream.on('error', (err) => {
        res.status(500).json({ error: 'Error downloading file', details: err });
        client.close();
    });
    } catch (err) {
        res.status(400).json({ error: 'Invalid file ID', details: err.message });
        client.close();
    }
});

// Start the server
app.listen(port, () => {
    console.log(`Server is running on http://localhost:${port}`);
});

