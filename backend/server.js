const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const { initDb, getDb, getIsSQLite } = require('./db');
const { initStorage, uploadFile, downloadFile, deleteFile } = require('./storage');
const { initSearch, indexDocument, searchDocuments, deleteDocument } = require('./search');

require('dotenv').config({ path: path.join(__dirname, '../.env') });

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST', 'DELETE']
  }
});

const PORT = process.env.PORT || 5000;
const JWT_SECRET = process.env.JWT_SECRET || 'supersecretjwtkey12345!';

// Configure Multer for file uploads (in-memory storage to stream to MinIO/local filesystem)
const storageConfig = multer.memoryStorage();
const upload = multer({
  storage: storageConfig,
  limits: {
    fileSize: 100 * 1024 * 1024 // 100 MB limit per file
  }
});

app.use(cors());
app.use(express.json());

// Socket.io connection logging
io.on('connection', (socket) => {
  console.log(`Socket client connected: ${socket.id}`);
  socket.on('disconnect', () => {
    console.log(`Socket client disconnected: ${socket.id}`);
  });
});

// Middleware for token authentication
function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  
  if (!token) return res.status(401).json({ error: 'Access token required' });
  
  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) return res.status(403).json({ error: 'Invalid or expired token' });
    req.user = user;
    next();
  });
}

// Log audit actions to database helper
async function logAction(userId, action) {
  const db = getDb();
  const isSQLite = getIsSQLite();
  const logId = isSQLite ? `log-${Date.now()}-${Math.random().toString(36).substr(2, 9)}` : undefined;
  
  try {
    await db('logs').insert({
      log_id: logId,
      user_id: userId,
      action: action,
      timestamp: db.fn.now()
    });
  } catch (err) {
    console.error('Audit logging failed:', err.message);
  }
}

// --- AUTHENTICATION ROUTES ---

app.post('/api/auth/register', async (req, res) => {
  const db = getDb();
  const { name, email, password, role } = req.body;
  
  if (!name || !email || !password) {
    return res.status(400).json({ error: 'Name, email, and password are required' });
  }
  
  try {
    const existing = await db('users').where({ email }).first();
    if (existing) {
      return res.status(400).json({ error: 'Email already registered' });
    }
    
    const hashedPassword = await bcrypt.hash(password, 10);
    const isSQLite = getIsSQLite();
    const userId = isSQLite ? `user-${Date.now()}-${Math.random().toString(36).substr(2, 9)}` : undefined;
    
    await db('users').insert({
      user_id: userId,
      name,
      email,
      password: hashedPassword,
      role: role || 'Viewer'
    });
    
    res.status(201).json({ message: 'User registered successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/auth/login', async (req, res) => {
  const db = getDb();
  const { email, password } = req.body;
  
  try {
    const user = await db('users').where({ email }).first();
    if (!user) {
      return res.status(400).json({ error: 'Invalid email or password' });
    }
    
    const valid = await bcrypt.compare(password, user.password);
    if (!valid) {
      return res.status(400).json({ error: 'Invalid email or password' });
    }
    
    const token = jwt.sign({
      user_id: user.user_id,
      name: user.name,
      email: user.email,
      role: user.role
    }, JWT_SECRET, { expiresIn: '24h' });
    
    await logAction(user.user_id, 'Logged in');
    
    res.json({
      token,
      user: {
        user_id: user.user_id,
        name: user.name,
        email: user.email,
        role: user.role
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- FILE OPERATIONS ---

// Upload a single file (called sequentially or in throttled parallel batches by client)
app.post('/api/files/upload', authenticateToken, upload.single('file'), async (req, res) => {
  const db = getDb();
  const isSQLite = getIsSQLite();
  
  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded' });
  }
  
  if (req.user.role !== 'Admin' && req.user.role !== 'Editor') {
    return res.status(403).json({ error: 'Permissions denied: Editor or Admin role required to upload' });
  }

  const fileId = isSQLite ? `file-${Date.now()}-${Math.random().toString(36).substr(2, 9)}` : undefined;
  
  try {
    // Upload file to MinIO / S3 or fall back to local disk
    const storagePath = await uploadFile(
      fileId || 'temp',
      req.file.buffer,
      req.file.originalname,
      req.file.mimetype
    );
    
    // Insert pending file details into Database
    const fileRecord = {
      file_id: fileId,
      file_name: req.file.originalname,
      file_type: req.file.originalname.split('.').pop() || 'unknown',
      file_size: req.file.size,
      storage_path: storagePath,
      status: 'pending',
      uploaded_by: req.user.user_id,
      uploaded_date: db.fn.now()
    };
    
    const [inserted] = await db('files').insert(fileRecord).returning('*');
    const responseRecord = inserted || { ...fileRecord, file_id: fileId };
    
    await logAction(req.user.user_id, `Uploaded file: ${req.file.originalname}`);
    
    // Broadcast upload queue event
    io.emit('file-status-updated', {
      file_id: responseRecord.file_id,
      file_name: responseRecord.file_name,
      status: 'pending',
      progress: 0
    });
    
    res.status(201).json(responseRecord);
  } catch (err) {
    console.error('Upload handler error:', err);
    res.status(500).json({ error: err.message });
  }
});

// Get all files with metadata
app.get('/api/files', authenticateToken, async (req, res) => {
  const db = getDb();
  try {
    const files = await db('files')
      .leftJoin('metadata', 'files.file_id', 'metadata.file_id')
      .select('files.*', 'metadata.summary', 'metadata.keyword', 'metadata.author', 'metadata.category')
      .orderBy('files.uploaded_date', 'desc');
      
    res.json(files);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get file's full text
app.get('/api/files/:id/text', authenticateToken, async (req, res) => {
  const db = getDb();
  try {
    const textData = await db('extracted_text').where({ file_id: req.params.id }).first();
    if (!textData) {
      return res.status(404).json({ error: 'Text content not found or not processed yet' });
    }
    res.json({ text_content: textData.text_content });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Download actual file
app.get('/api/files/download/:id', async (req, res) => {
  const db = getDb();
  try {
    const file = await db('files').where({ file_id: req.params.id }).first();
    if (!file) {
      return res.status(404).json({ error: 'File not found' });
    }
    
    const fileBuffer = await downloadFile(file.storage_path);
    
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(file.file_name)}"`);
    res.send(fileBuffer);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete a file
app.delete('/api/files/:id', authenticateToken, async (req, res) => {
  const db = getDb();
  
  if (req.user.role !== 'Admin' && req.user.role !== 'Editor') {
    return res.status(403).json({ error: 'Permissions denied: Editor or Admin role required' });
  }
  
  try {
    const file = await db('files').where({ file_id: req.params.id }).first();
    if (!file) {
      return res.status(404).json({ error: 'File not found' });
    }
    
    // Delete from storage
    await deleteFile(file.storage_path);
    
    // Delete from OpenSearch / Local FTS
    await deleteDocument(req.params.id);
    
    // Delete from database (explicit cleanup for SQLite where CASCADE may not fire)
    await db('metadata').where({ file_id: req.params.id }).delete();
    await db('files').where({ file_id: req.params.id }).delete();
    
    await logAction(req.user.user_id, `Deleted file: ${file.file_name}`);
    
    // Broadcast update to sockets
    io.emit('file-deleted', { file_id: req.params.id });
    
    res.json({ message: 'File deleted successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- SEARCH ROUTE ---
app.get('/api/search', authenticateToken, async (req, res) => {
  const { q, category, file_type } = req.query;
  try {
    const results = await searchDocuments(q, { category, file_type });
    res.json(results);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- AUDIT LOGS ROUTE ---
app.get('/api/logs', authenticateToken, async (req, res) => {
  const db = getDb();
  
  if (req.user.role !== 'Admin' && req.user.role !== 'Auditor') {
    return res.status(403).json({ error: 'Permissions denied: Auditor or Admin role required' });
  }
  
  try {
    const logs = await db('logs')
      .leftJoin('users', 'logs.user_id', 'users.user_id')
      .select('logs.*', 'users.name as user_name', 'users.email as user_email', 'users.role as user_role')
      .orderBy('logs.timestamp', 'desc')
      .limit(100);
      
    res.json(logs);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- USER MANAGEMENT (Admin Only) ---
app.get('/api/users', authenticateToken, async (req, res) => {
  const db = getDb();
  if (req.user.role !== 'Admin') {
    return res.status(403).json({ error: 'Admin role required' });
  }
  try {
    const users = await db('users').select('user_id', 'name', 'email', 'role', 'created_at');
    res.json(users);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/users/role', authenticateToken, async (req, res) => {
  const db = getDb();
  if (req.user.role !== 'Admin') {
    return res.status(403).json({ error: 'Admin role required' });
  }
  
  const { user_id, role } = req.body;
  try {
    await db('users').where({ user_id }).update({ role });
    await logAction(req.user.user_id, `Updated user role for user ID ${user_id} to ${role}`);
    res.json({ message: 'User role updated successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete a user (Admin only)
app.delete('/api/users/:id', authenticateToken, async (req, res) => {
  const db = getDb();
  if (req.user.role !== 'Admin') {
    return res.status(403).json({ error: 'Admin role required' });
  }
  
  try {
    const targetUser = await db('users').where({ user_id: req.params.id }).first();
    if (!targetUser) {
      return res.status(404).json({ error: 'User not found' });
    }
    
    // Prevent deleting root admin
    if (targetUser.email === 'admin@dataarchive.com') {
      return res.status(400).json({ error: 'Cannot delete the root admin account' });
    }
    
    await db('users').where({ user_id: req.params.id }).delete();
    await logAction(req.user.user_id, `Deleted user: ${targetUser.name} (${targetUser.email})`);
    
    res.json({ message: 'User deleted successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- DASHBOARD STATS ---
app.get('/api/stats', authenticateToken, async (req, res) => {
  const db = getDb();
  try {
    // Total Count & Size
    const summary = await db('files')
      .select(
        db.raw('count(*) as count'),
        db.raw('coalesce(sum(file_size), 0) as total_size')
      ).first();
      
    // Status distribution
    const statusCounts = await db('files')
      .select('status')
      .count('* as count')
      .groupBy('status');
      
    // Category distribution
    const categoryCounts = await db('metadata')
      .select('category')
      .count('* as count')
      .groupBy('category');

    // Recent activity logs
    const recentLogs = await db('logs')
      .leftJoin('users', 'logs.user_id', 'users.user_id')
      .select('logs.action', 'logs.timestamp', 'users.name as user_name')
      .orderBy('logs.timestamp', 'desc')
      .limit(5);
      
    res.json({
      total_files: parseInt(summary.count || 0),
      total_size: parseInt(summary.total_size || 0),
      status_distribution: statusCounts,
      category_distribution: categoryCounts,
      recent_logs: recentLogs
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- PYTHON WORKER INTEGRATION ENDPOINTS ---

// Worker pulls pending files
app.get('/api/worker/pending', async (req, res) => {
  const db = getDb();
  try {
    const files = await db('files')
      .where({ status: 'pending' })
      .select('file_id', 'file_name', 'file_type', 'storage_path')
      .limit(10);
    res.json(files);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Worker updates file processing status
app.post('/api/worker/status', async (req, res) => {
  const db = getDb();
  const { file_id, status, progress } = req.body;
  
  try {
    await db('files').where({ file_id }).update({ status });
    
    // Broadcast status to all frontend clients
    io.emit('file-status-updated', { file_id, status, progress: progress || 0 });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Worker uploads metadata and indexes text
app.post('/api/worker/metadata', async (req, res) => {
  const db = getDb();
  const isSQLite = getIsSQLite();
  const { file_id, text_content, summary, keywords, author, category } = req.body;
  
  try {
    // 1. Write metadata
    const metadataId = isSQLite ? `meta-${Date.now()}-${Math.random().toString(36).substr(2, 9)}` : undefined;
    
    const metadataRecord = {
      metadata_id: metadataId,
      file_id,
      summary,
      keyword: Array.isArray(keywords) ? keywords.join(', ') : keywords,
      author: author || 'Unknown',
      category: category || 'General',
      created_date: db.fn.now()
    };
    
    // Check if metadata already exists
    const existing = await db('metadata').where({ file_id }).first();
    if (existing) {
      await db('metadata').where({ file_id }).update(metadataRecord);
    } else {
      await db('metadata').insert(metadataRecord);
    }
    
    // 2. Index text content and metadata
    await indexDocument(file_id, {
      file_name: (await db('files').where({ file_id }).first())?.file_name || '',
      text_content,
      summary,
      author: author || 'Unknown',
      category: category || 'General',
      keywords: Array.isArray(keywords) ? keywords.join(', ') : keywords,
      uploaded_date: new Date()
    });

    // 3. Mark file as completed
    await db('files').where({ file_id }).update({ status: 'completed' });
    
    // Broadcast final socket status update
    io.emit('file-status-updated', { file_id, status: 'completed', progress: 100 });
    
    res.json({ success: true });
  } catch (err) {
    console.error('Worker metadata submission error:', err);
    res.status(500).json({ error: err.message });
  }
});

// --- SERVER INITIALIZATION ---
async function startServer() {
  await initDb();
  await initStorage();
  await initSearch();
  
  server.listen(PORT, () => {
    console.log(`Server listening on port ${PORT}`);
  });
}

startServer().catch(err => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
