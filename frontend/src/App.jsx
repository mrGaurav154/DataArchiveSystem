import React, { useState, useEffect, useRef } from 'react';
import { io } from 'socket.io-client';
import { 
  FileText, Search, Upload, History, Users, LogOut, Shield, Database, 
  CheckCircle, AlertCircle, Loader, Filter, Download, Trash2, Info, ChevronRight, X, Clock, HardDrive, UserPlus
} from 'lucide-react';

const API_URL = 'http://localhost:5000';

export default function App() {
  const [token, setToken] = useState(localStorage.getItem('token') || '');
  const [user, setUser] = useState(JSON.parse(localStorage.getItem('user') || 'null'));
  const [activeTab, setActiveTab] = useState('search');
  
  // Auth Form State
  const [email, setEmail] = useState('admin@dataarchive.com');
  const [password, setPassword] = useState('admin123');
  const [authError, setAuthError] = useState('');
  
  // Dashboard Stats State
  const [stats, setStats] = useState(null);
  
  // Search State
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [selectedFile, setSelectedFile] = useState(null);
  const [selectedFileText, setSelectedFileText] = useState('');
  const [searchLoading, setSearchLoading] = useState(false);
  const [showTextPanel, setShowTextPanel] = useState(false);

  // Queue Upload State
  const [uploadQueue, setUploadQueue] = useState([]);
  const [isUploading, setIsUploading] = useState(false);
  const uploadIndexRef = useRef(0);
  const activeUploadsCountRef = useRef(0);
  const MAX_CONCURRENT_UPLOADS = 4;
  
  // Logs & Users State
  const [logs, setLogs] = useState([]);
  const [usersList, setUsersList] = useState([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [usersLoading, setUsersLoading] = useState(false);
  
  // Registration Modal State
  const [showRegisterModal, setShowRegisterModal] = useState(false);
  const [regName, setRegName] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regRole, setRegRole] = useState('Viewer');
  const [regError, setRegError] = useState('');
  const [regSuccess, setRegSuccess] = useState('');
  
  // Socket.io Connection
  const socketRef = useRef(null);

  useEffect(() => {
    if (token) {
      // Connect websocket
      socketRef.current = io(API_URL);
      
      socketRef.current.on('connect', () => {
        console.log('Connected to socket server');
      });

      // Handle worker status updates
      socketRef.current.on('file-status-updated', ({ file_id, status, progress }) => {
        console.log(`Socket status update: ${file_id} -> ${status} (${progress}%)`);
        
        // Update uploader queue status in UI
        setUploadQueue(prev => prev.map(item => {
          if (item.file_id === file_id || item.db_id === file_id) {
            return { 
              ...item, 
              status: status === 'pending' ? 'processing' : status, 
              progress: progress || item.progress 
            };
          }
          return item;
        }));

        // Refresh stats and search if a file completed
        if (status === 'completed') {
          fetchStats();
          executeSearch();
        }
      });

      socketRef.current.on('file-deleted', ({ file_id }) => {
        setSearchResults(prev => prev.filter(f => f.file_id !== file_id));
        if (selectedFile?.file_id === file_id) {
          setSelectedFile(null);
        }
        fetchStats();
      });

      // Initial fetches
      fetchStats();
      executeSearch();
    } else {
      if (socketRef.current) {
        socketRef.current.disconnect();
      }
    }
    
    return () => {
      if (socketRef.current) {
        socketRef.current.disconnect();
      }
    };
  }, [token]);

  // Auto-search when filters change
  useEffect(() => {
    if (token) {
      executeSearch();
    }
  }, [categoryFilter, typeFilter]);

  // Trigger uploads queue processing when queue changes
  useEffect(() => {
    if (uploadQueue.length > 0 && isUploading) {
      processNextUploads();
    }
  }, [uploadQueue, isUploading]);

  // --- API CALLS ---

  const handleLogin = async (e) => {
    e.preventDefault();
    setAuthError('');
    try {
      const res = await fetch(`${API_URL}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Login failed');
      
      localStorage.setItem('token', data.token);
      localStorage.setItem('user', JSON.stringify(data.user));
      setToken(data.token);
      setUser(data.user);
    } catch (err) {
      setAuthError(err.message);
    }
  };

  const handleLogout = () => {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    setToken('');
    setUser(null);
  };

  const fetchStats = async () => {
    try {
      const res = await fetch(`${API_URL}/api/stats`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      const data = await res.json();
      if (res.ok) setStats(data);
    } catch (err) {
      console.error('Error fetching stats:', err);
    }
  };

  const executeSearch = async () => {
    setSearchLoading(true);
    try {
      const queryParams = new URLSearchParams();
      if (searchQuery) queryParams.append('q', searchQuery);
      if (categoryFilter) queryParams.append('category', categoryFilter);
      if (typeFilter) queryParams.append('file_type', typeFilter);
      
      const res = await fetch(`${API_URL}/api/search?${queryParams.toString()}`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      const data = await res.json();
      if (res.ok) setSearchResults(data);
    } catch (err) {
      console.error('Search error:', err);
    } finally {
      setSearchLoading(false);
    }
  };

  const fetchFileText = async (fileId) => {
    try {
      const res = await fetch(`${API_URL}/api/files/${fileId}/text`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      const data = await res.json();
      if (res.ok) {
        setSelectedFileText(data.text_content);
      } else {
        setSelectedFileText('Full text not available or processing not completed yet.');
      }
    } catch (err) {
      setSelectedFileText('Error loading file text.');
    }
  };

  const handleDeleteFile = async (fileId) => {
    if (!window.confirm('Are you sure you want to delete this document? This cannot be undone.')) return;
    try {
      const res = await fetch(`${API_URL}/api/files/${fileId}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (res.ok) {
        setSelectedFile(null);
        executeSearch();
        fetchStats();
      } else {
        const data = await res.json();
        alert(data.error || 'Failed to delete file');
      }
    } catch (err) {
      console.error(err);
    }
  };

  const fetchLogs = async () => {
    setLogsLoading(true);
    try {
      const res = await fetch(`${API_URL}/api/logs`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      const data = await res.json();
      if (res.ok) setLogs(data);
    } catch (err) {
      console.error(err);
    } finally {
      setLogsLoading(false);
    }
  };

  const fetchUsers = async () => {
    setUsersLoading(true);
    try {
      const res = await fetch(`${API_URL}/api/users`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      const data = await res.json();
      if (res.ok) setUsersList(data);
    } catch (err) {
      console.error(err);
    } finally {
      setUsersLoading(false);
    }
  };

  const handleUpdateRole = async (userId, newRole) => {
    try {
      const res = await fetch(`${API_URL}/api/users/role`, {
        method: 'POST',
        headers: { 
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ user_id: userId, role: newRole })
      });
      if (res.ok) {
        fetchUsers();
        fetchStats();
      } else {
        const data = await res.json();
        alert(data.error || 'Failed to update user role');
      }
    } catch (err) {
      console.error(err);
    }
  };

  const handleRegisterUser = async (e) => {
    e.preventDefault();
    setRegError('');
    setRegSuccess('');
    try {
      const res = await fetch(`${API_URL}/api/auth/register`, {
        method: 'POST',
        headers: { 
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ name: regName, email: regEmail, password: regPassword, role: regRole })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Registration failed');
      setRegSuccess(`User "${regName}" registered successfully!`);
      setRegName('');
      setRegEmail('');
      setRegPassword('');
      setRegRole('Viewer');
      fetchUsers();
    } catch (err) {
      setRegError(err.message);
    }
  };

  const handleDeleteUser = async (userId) => {
    if (!window.confirm('Are you sure you want to delete this user? This cannot be undone.')) return;
    try {
      const res = await fetch(`${API_URL}/api/users/${userId}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (res.ok) {
        fetchUsers();
      } else {
        const data = await res.json();
        alert(data.error || 'Failed to delete user');
      }
    } catch (err) {
      console.error(err);
    }
  };

  // --- UPLOAD PIPELINE QUEUE LOGIC ---

  const handleFileSelection = (e) => {
    const files = Array.from(e.target.files);
    addFilesToQueue(files);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    const files = Array.from(e.dataTransfer.files);
    addFilesToQueue(files);
  };

  const addFilesToQueue = (files) => {
    const newItems = files.map(file => ({
      id: `queue-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      file,
      file_name: file.name,
      file_size: file.size,
      status: 'queued', // queued, uploading, processing, completed, failed
      progress: 0,
      db_id: null
    }));
    setUploadQueue(prev => [...prev, ...newItems]);
  };

  const startQueueUpload = () => {
    if (uploadQueue.filter(f => f.status === 'queued').length === 0) return;
    uploadIndexRef.current = 0;
    activeUploadsCountRef.current = 0;
    setIsUploading(true);
  };

  const processNextUploads = () => {
    // Process items in the queue up to the concurrency limit
    while (
      activeUploadsCountRef.current < MAX_CONCURRENT_UPLOADS &&
      uploadIndexRef.current < uploadQueue.length
    ) {
      const item = uploadQueue[uploadIndexRef.current];
      if (item.status === 'queued') {
        uploadSingleFile(item);
      }
      uploadIndexRef.current++;
    }
  };

  const uploadSingleFile = (queueItem) => {
    activeUploadsCountRef.current++;
    
    // Update status in local UI to uploading
    setUploadQueue(prev => prev.map(item => 
      item.id === queueItem.id ? { ...item, status: 'uploading' } : item
    ));

    const formData = new FormData();
    formData.append('file', queueItem.file);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_URL}/api/files/upload`, true);
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);

    // Track upload progress
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        const percentComplete = Math.round((event.loaded / event.total) * 100);
        // Cap upload progress at 99% until backend responds
        const displayedProgress = Math.min(percentComplete, 99);
        setUploadQueue(prev => prev.map(item => 
          item.id === queueItem.id ? { ...item, progress: displayedProgress } : item
        ));
      }
    };

    xhr.onload = () => {
      activeUploadsCountRef.current--;
      
      if (xhr.status === 201) {
        try {
          const dbRecord = JSON.parse(xhr.responseText);
          // Set to processing (as backend inserts with 'pending' and registers worker to pick it up)
          setUploadQueue(prev => prev.map(item => 
            item.id === queueItem.id ? { 
              ...item, 
              status: 'processing', 
              progress: 100,
              db_id: dbRecord.file_id 
            } : item
          ));
        } catch (e) {
          setUploadQueue(prev => prev.map(item => 
            item.id === queueItem.id ? { ...item, status: 'failed', error: 'Invalid response' } : item
          ));
        }
      } else {
        let errorMsg = 'Upload failed';
        try {
          const resJson = JSON.parse(xhr.responseText);
          errorMsg = resJson.error || errorMsg;
        } catch (e) {}
        
        setUploadQueue(prev => prev.map(item => 
          item.id === queueItem.id ? { ...item, status: 'failed', error: errorMsg } : item
        ));
      }

      // Trigger next batch in queue
      processNextUploads();
      
      // Stop uploading state if active count is 0 and no more queued files
      const remainingQueued = uploadQueue.slice(uploadIndexRef.current).some(f => f.status === 'queued');
      if (activeUploadsCountRef.current === 0 && !remainingQueued) {
        setIsUploading(false);
        fetchStats();
      }
    };

    xhr.onerror = () => {
      activeUploadsCountRef.current--;
      setUploadQueue(prev => prev.map(item => 
        item.id === queueItem.id ? { ...item, status: 'failed', error: 'Network error' } : item
      ));
      processNextUploads();
    };

    xhr.send(formData);
  };

  const clearCompleted = () => {
    setUploadQueue(prev => prev.filter(item => item.status !== 'completed' && item.status !== 'failed'));
  };

  // Helper formatting tools
  const formatBytes = (bytes, decimals = 2) => {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const dm = decimals < 0 ? 0 : decimals;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
  };

  const formatDate = (dateStr) => {
    if (!dateStr) return 'N/A';
    return new Date(dateStr).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  };

  // --- RENDERS ---

  if (!token) {
    return (
      <div className="app-container" style={{ justifyContent: 'center', alignItems: 'center' }}>
        <form onSubmit={handleLogin} className="glass-panel animate-slide-up" style={{ padding: '40px', width: '420px', display: 'flex', flexDirection: 'column', gap: '24px' }}>
          <div style={{ textAlign: 'center' }}>
            <div style={{ display: 'inline-flex', padding: '16px', background: 'rgba(6, 182, 212, 0.1)', color: 'var(--accent-cyan)', borderRadius: '16px', marginBottom: '16px' }}>
              <Database size={36} />
            </div>
            <h2 style={{ fontSize: '24px', fontWeight: '700', marginBottom: '8px' }}>DataArchive</h2>
            <p style={{ color: 'var(--text-secondary)', fontSize: '14px' }}>Document Indexing & Search Portal</p>
          </div>
          
          {authError && (
            <div style={{ display: 'flex', gap: '8px', padding: '12px 16px', background: 'rgba(244, 63, 94, 0.1)', border: '1px solid rgba(244, 63, 94, 0.2)', color: 'var(--accent-rose)', borderRadius: '8px', fontSize: '14px' }}>
              <AlertCircle size={18} style={{ flexShrink: 0 }} />
              <span>{authError}</span>
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <label style={{ fontSize: '13px', fontWeight: '500', color: 'var(--text-secondary)' }}>Email Address</label>
            <input 
              type="email" 
              className="input-field" 
              value={email} 
              onChange={e => setEmail(e.target.value)} 
              required
            />
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <label style={{ fontSize: '13px', fontWeight: '500', color: 'var(--text-secondary)' }}>Password</label>
            <input 
              type="password" 
              className="input-field" 
              value={password} 
              onChange={e => setPassword(e.target.value)} 
              required
            />
          </div>

          <button type="submit" className="btn-primary" style={{ justifyContent: 'center', marginTop: '10px' }}>
            Sign In
          </button>
          
          <div style={{ fontSize: '12px', color: 'var(--text-muted)', textAlign: 'center', background: 'rgba(255,255,255,0.02)', padding: '10px', borderRadius: '8px' }}>
            Default Credentials (Prefilled): <br/>
            <strong>admin@dataarchive.com</strong> / <strong>admin123</strong>
          </div>
        </form>
      </div>
    );
  }

  return (
    <div className="app-container">
      {/* Sidebar Navigation */}
      <aside className="glass-panel" style={{ width: 'var(--sidebar-width)', margin: '16px', display: 'flex', flexDirection: 'column', padding: '24px 16px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '0 8px 24px 8px', borderBottom: '1px solid var(--border-color)', marginBottom: '24px' }}>
          <div style={{ display: 'flex', padding: '8px', background: 'rgba(6, 182, 212, 0.1)', color: 'var(--accent-cyan)', borderRadius: '10px' }}>
            <Database size={20} />
          </div>
          <div>
            <h2 style={{ fontSize: '18px', fontWeight: '700', letterSpacing: '-0.02em' }}>DataArchive</h2>
            <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>v1.0.0</span>
          </div>
        </div>

        {/* User Info Capsule */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '12px', background: 'rgba(255, 255, 255, 0.03)', border: '1px solid var(--border-color)', borderRadius: '12px', marginBottom: '24px' }}>
          <div style={{ display: 'flex', padding: '8px', background: 'rgba(139, 92, 246, 0.1)', color: 'var(--accent-purple)', borderRadius: '8px' }}>
            <Shield size={16} />
          </div>
          <div style={{ overflow: 'hidden' }}>
            <h4 style={{ fontSize: '13px', fontWeight: '600', textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap' }}>{user.name}</h4>
            <span style={{ fontSize: '11px', color: 'var(--accent-cyan)', textTransform: 'uppercase', fontWeight: '600' }}>{user.role}</span>
          </div>
        </div>

        {/* Menu Items */}
        <nav style={{ display: 'flex', flexDirection: 'column', gap: '8px', flexGrow: 1 }}>
          <button 
            className={`btn-secondary ${activeTab === 'dashboard' ? 'active' : ''}`}
            onClick={() => setActiveTab('dashboard')}
            style={{ justifyContent: 'flex-start', padding: '12px 16px', border: 'none', background: activeTab === 'dashboard' ? 'rgba(6, 182, 212, 0.1)' : 'transparent', color: activeTab === 'dashboard' ? 'var(--accent-cyan)' : 'var(--text-secondary)' }}
          >
            <History size={18} />
            <span>Dashboard</span>
          </button>
          
          <button 
            className={`btn-secondary ${activeTab === 'search' ? 'active' : ''}`}
            onClick={() => { setActiveTab('search'); executeSearch(); }}
            style={{ justifyContent: 'flex-start', padding: '12px 16px', border: 'none', background: activeTab === 'search' ? 'rgba(6, 182, 212, 0.1)' : 'transparent', color: activeTab === 'search' ? 'var(--accent-cyan)' : 'var(--text-secondary)' }}
          >
            <Search size={18} />
            <span>Document Search</span>
          </button>
          
          <button 
            className={`btn-secondary ${activeTab === 'upload' ? 'active' : ''}`}
            onClick={() => setActiveTab('upload')}
            style={{ justifyContent: 'flex-start', padding: '12px 16px', border: 'none', background: activeTab === 'upload' ? 'rgba(6, 182, 212, 0.1)' : 'transparent', color: activeTab === 'upload' ? 'var(--accent-cyan)' : 'var(--text-secondary)' }}
          >
            <Upload size={18} />
            <span>Batch Upload</span>
            {uploadQueue.length > 0 && (
              <span style={{ marginLeft: 'auto', background: 'var(--accent-cyan)', color: '#000', fontSize: '11px', fontWeight: '700', padding: '2px 6px', borderRadius: '999px' }}>
                {uploadQueue.length}
              </span>
            )}
          </button>
          
          {(user.role === 'Admin' || user.role === 'Auditor') && (
            <button 
              className={`btn-secondary ${activeTab === 'logs' ? 'active' : ''}`}
              onClick={() => { setActiveTab('logs'); fetchLogs(); }}
              style={{ justifyContent: 'flex-start', padding: '12px 16px', border: 'none', background: activeTab === 'logs' ? 'rgba(6, 182, 212, 0.1)' : 'transparent', color: activeTab === 'logs' ? 'var(--accent-cyan)' : 'var(--text-secondary)' }}
            >
              <FileText size={18} />
              <span>Audit Logs</span>
            </button>
          )}

          {user.role === 'Admin' && (
            <button 
              className={`btn-secondary ${activeTab === 'users' ? 'active' : ''}`}
              onClick={() => { setActiveTab('users'); fetchUsers(); }}
              style={{ justifyContent: 'flex-start', padding: '12px 16px', border: 'none', background: activeTab === 'users' ? 'rgba(6, 182, 212, 0.1)' : 'transparent', color: activeTab === 'users' ? 'var(--accent-cyan)' : 'var(--text-secondary)' }}
            >
              <Users size={18} />
              <span>Users</span>
            </button>
          )}
        </nav>

        {/* Logout */}
        <button 
          onClick={handleLogout}
          className="btn-secondary" 
          style={{ justifyContent: 'flex-start', marginTop: 'auto', color: 'var(--accent-rose)', border: 'none', background: 'transparent' }}
        >
          <LogOut size={18} />
          <span>Sign Out</span>
        </button>
      </aside>

      {/* Main Workspace Panel */}
      <main className="main-content">
        
        {/* --- TAB: DASHBOARD --- */}
        {activeTab === 'dashboard' && (
          <div className="animate-fade-in" style={{ display: 'flex', flexDirection: 'column', gap: '30px' }}>
            <div>
              <h1 style={{ fontSize: '28px', fontWeight: '700', marginBottom: '6px' }}>Dashboard Overview</h1>
              <p style={{ color: 'var(--text-secondary)', fontSize: '14px' }}>Archiving performance metrics and system analysis.</p>
            </div>

            {/* Metrics Row */}
            <div className="stats-grid">
              <div className="glass-panel stat-card">
                <div className="stat-icon" style={{ background: 'rgba(6, 182, 212, 0.1)', color: 'var(--accent-cyan)' }}>
                  <FileText size={22} />
                </div>
                <div>
                  <h4 style={{ fontSize: '24px', fontWeight: '700' }}>{stats?.total_files || 0}</h4>
                  <span style={{ fontSize: '13px', color: 'var(--text-secondary)' }}>Indexed Files</span>
                </div>
              </div>

              <div className="glass-panel stat-card">
                <div className="stat-icon" style={{ background: 'rgba(139, 92, 246, 0.1)', color: 'var(--accent-purple)' }}>
                  <HardDrive size={22} />
                </div>
                <div>
                  <h4 style={{ fontSize: '24px', fontWeight: '700' }}>{formatBytes(stats?.total_size || 0)}</h4>
                  <span style={{ fontSize: '13px', color: 'var(--text-secondary)' }}>Storage Used</span>
                </div>
              </div>

              <div className="glass-panel stat-card">
                <div className="stat-icon" style={{ background: 'rgba(245, 158, 11, 0.1)', color: 'var(--accent-amber)' }}>
                  <Loader size={22} />
                </div>
                <div>
                  <h4 style={{ fontSize: '24px', fontWeight: '700' }}>
                    {stats?.status_distribution?.find(s => s.status === 'processing' || s.status === 'pending')?.count || 0}
                  </h4>
                  <span style={{ fontSize: '13px', color: 'var(--text-secondary)' }}>Processing Queued</span>
                </div>
              </div>

              <div className="glass-panel stat-card">
                <div className="stat-icon" style={{ background: 'rgba(16, 185, 129, 0.1)', color: 'var(--accent-emerald)' }}>
                  <CheckCircle size={22} />
                </div>
                <div>
                  <h4 style={{ fontSize: '24px', fontWeight: '700' }}>
                    {stats?.status_distribution?.find(s => s.status === 'completed')?.count || 0}
                  </h4>
                  <span style={{ fontSize: '13px', color: 'var(--text-secondary)' }}>Successfully Indexed</span>
                </div>
              </div>
            </div>

            {/* Layout Panels */}
            <div style={{ display: 'grid', gridTemplateColumns: '3fr 2fr', gap: '30px' }}>
              
              {/* Category distribution */}
              <div className="glass-panel" style={{ padding: '24px' }}>
                <h3 style={{ fontSize: '18px', fontWeight: '600', marginBottom: '20px', display: 'flex', alignItems: 'center', gap: '8px' }}><Filter size={18} /> Document Categories</h3>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                  {stats?.category_distribution?.length > 0 ? (
                    stats.category_distribution.map((cat, i) => {
                      const percentage = Math.round((cat.count / stats.total_files) * 100) || 0;
                      return (
                        <div key={i}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', marginBottom: '6px' }}>
                            <span className={`badge badge-${(cat.category || 'general').toLowerCase()}`} style={{ fontSize: '10px' }}>
                              {cat.category || 'General'}
                            </span>
                            <span style={{ color: 'var(--text-secondary)', marginLeft: 'auto' }}>{cat.count} files ({percentage}%)</span>
                          </div>
                          <div style={{ height: '6px', background: 'rgba(255,255,255,0.05)', borderRadius: '3px', overflow: 'hidden' }}>
                            <div style={{ height: '100%', width: `${percentage}%`, background: `linear-gradient(90deg, var(--accent-cyan), var(--accent-purple))`, borderRadius: '3px' }}></div>
                          </div>
                        </div>
                      );
                    })
                  ) : (
                    <div style={{ color: 'var(--text-muted)', fontSize: '14px', textAlign: 'center', padding: '20px 0' }}>No categories recorded yet. Upload some files to categorize.</div>
                  )}
                </div>
              </div>

              {/* Recent activity */}
              <div className="glass-panel" style={{ padding: '24px' }}>
                <h3 style={{ fontSize: '18px', fontWeight: '600', marginBottom: '20px', display: 'flex', alignItems: 'center', gap: '8px' }}><Clock size={18} /> System Activity</h3>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                  {stats?.recent_logs?.length > 0 ? (
                    stats.recent_logs.map((log, i) => (
                      <div key={i} style={{ display: 'flex', gap: '12px', fontSize: '13px', borderBottom: i < stats.recent_logs.length - 1 ? '1px solid var(--border-color)' : 'none', paddingBottom: '12px' }}>
                        <div style={{ marginTop: '2px', color: 'var(--accent-cyan)' }}>
                          <Info size={14} />
                        </div>
                        <div>
                          <p style={{ color: 'var(--text-primary)' }}>{log.action}</p>
                          <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>by {log.user_name} • {formatDate(log.timestamp)}</span>
                        </div>
                      </div>
                    ))
                  ) : (
                    <div style={{ color: 'var(--text-muted)', fontSize: '14px', textAlign: 'center', padding: '20px 0' }}>No recent activities.</div>
                  )}
                </div>
              </div>

            </div>
          </div>
        )}

        {/* --- TAB: DOCUMENT SEARCH --- */}
        {activeTab === 'search' && (
          <div className="animate-fade-in" style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h1 style={{ fontSize: '28px', fontWeight: '700', marginBottom: '6px' }}>Document Archives</h1>
                <p style={{ color: 'var(--text-secondary)', fontSize: '14px' }}>Full-text instant indexing search.</p>
              </div>
            </div>

            {/* Spotlight Search Header */}
            <div className="glass-panel" style={{ padding: '20px', display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap' }}>
              <div style={{ position: 'relative', flexGrow: 1, minWidth: '300px' }}>
                <Search style={{ position: 'absolute', left: '16px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} size={18} />
                <input 
                  type="text" 
                  className="input-field" 
                  style={{ paddingLeft: '48px' }}
                  placeholder="Search file name, extracted text, summary, author, keywords..." 
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && executeSearch()}
                />
              </div>

              {/* Filters */}
              <div style={{ display: 'flex', gap: '8px' }}>
                <select 
                  className="input-field" 
                  style={{ width: '150px' }}
                  value={categoryFilter}
                  onChange={e => setCategoryFilter(e.target.value)}
                >
                  <option value="">All Categories</option>
                  <option value="Invoice">Invoice</option>
                  <option value="Agreement">Agreement</option>
                  <option value="Resume">Resume</option>
                  <option value="Manual">Manual</option>
                  <option value="Report">Report</option>
                  <option value="General">General</option>
                </select>

                <select 
                  className="input-field" 
                  style={{ width: '130px' }}
                  value={typeFilter}
                  onChange={e => setTypeFilter(e.target.value)}
                >
                  <option value="">All Types</option>
                  <option value="pdf">PDF</option>
                  <option value="png">PNG</option>
                  <option value="jpg">JPG</option>
                  <option value="jpeg">JPEG</option>
                </select>

                <button className="btn-primary" onClick={executeSearch} disabled={searchLoading}>
                  {searchLoading ? <Loader size={18} className="animate-spin" /> : <Search size={18} />}
                  <span>Search</span>
                </button>
              </div>
            </div>

            {/* Results Grid */}
            {searchResults.length > 0 ? (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: '20px' }}>
                {searchResults.map((file, i) => (
                  <div 
                    key={file.file_id || i}
                    className="glass-panel-interactive animate-slide-up"
                    style={{ animationDelay: `${i * 0.05}s`, display: 'flex', flexDirection: 'column', padding: '24px', cursor: 'pointer' }}
                    onClick={() => {
                      setSelectedFile(file);
                      fetchFileText(file.file_id);
                      setShowTextPanel(false);
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '16px' }}>
                      <span className={`badge badge-${(file.category || 'General').toLowerCase()}`}>
                        {file.category || 'General'}
                      </span>
                      <span style={{ fontSize: '11px', color: 'var(--text-muted)', marginLeft: 'auto' }}>
                        {formatBytes(file.file_size)}
                      </span>
                    </div>

                    <h3 style={{ fontSize: '16px', fontWeight: '600', marginBottom: '8px', textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap' }} title={file.file_name}>
                      {file.file_name}
                    </h3>
                    
                    {file.summary ? (
                      <p style={{ fontSize: '13px', color: 'var(--text-secondary)', display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden', textOverflow: 'ellipsis', lineHeight: '1.5', marginBottom: '16px', flexGrow: 1 }}>
                        {file.summary}
                      </p>
                    ) : (
                      <p style={{ fontSize: '13px', color: 'var(--text-muted)', fontStyle: 'italic', marginBottom: '16px', flexGrow: 1 }}>
                        AI summarization pending...
                      </p>
                    )}

                    <div style={{ borderTop: '1px solid var(--border-color)', paddingTop: '12px', display: 'flex', justifyContent: 'space-between', fontSize: '11px', color: 'var(--text-muted)' }}>
                      <span>By: {file.author || 'Unknown'}</span>
                      <span style={{ marginLeft: 'auto' }}>{formatDate(file.uploaded_date)}</span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="glass-panel" style={{ padding: '60px', textAlign: 'center', color: 'var(--text-secondary)' }}>
                {searchLoading ? (
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '16px' }}>
                    <Loader size={36} style={{ animation: 'spin 1s linear infinite', color: 'var(--accent-cyan)' }} />
                    <span>Searching index...</span>
                  </div>
                ) : (
                  <div>
                    <Search size={40} style={{ color: 'var(--text-muted)', marginBottom: '16px' }} />
                    <p style={{ fontSize: '16px', fontWeight: '500' }}>No documents found</p>
                    <p style={{ fontSize: '14px', color: 'var(--text-muted)', marginTop: '4px' }}>Try adjusting your keywords or uploading new files.</p>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* --- TAB: BATCH UPLOAD (100+ FILES) --- */}
        {activeTab === 'upload' && (
          <div className="animate-fade-in" style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
            <div>
              <h1 style={{ fontSize: '28px', fontWeight: '700', marginBottom: '6px' }}>Batch Document Uploader</h1>
              <p style={{ color: 'var(--text-secondary)', fontSize: '14px' }}>Select or drag and drop files (handles 100+ files asynchronously with throttling).</p>
            </div>

            {/* Queue Metrics Summary */}
            {uploadQueue.length > 0 && (
              <div className="glass-panel" style={{ padding: '20px', display: 'flex', gap: '30px', alignItems: 'center', flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', gap: '16px' }}>
                  <div style={{ fontSize: '13px' }}>
                    <span style={{ color: 'var(--text-secondary)' }}>Total Queue: </span>
                    <strong style={{ fontSize: '16px' }}>{uploadQueue.length}</strong>
                  </div>
                  <div style={{ fontSize: '13px' }}>
                    <span style={{ color: 'var(--accent-amber)' }}>Queued: </span>
                    <strong style={{ fontSize: '16px' }}>{uploadQueue.filter(f => f.status === 'queued').length}</strong>
                  </div>
                  <div style={{ fontSize: '13px' }}>
                    <span style={{ color: 'var(--accent-cyan)' }}>Uploading: </span>
                    <strong style={{ fontSize: '16px' }}>{uploadQueue.filter(f => f.status === 'uploading').length}</strong>
                  </div>
                  <div style={{ fontSize: '13px' }}>
                    <span style={{ color: 'var(--accent-cyan)' }}>Processing (OCR/AI): </span>
                    <strong style={{ fontSize: '16px' }}>{uploadQueue.filter(f => f.status === 'processing').length}</strong>
                  </div>
                  <div style={{ fontSize: '13px' }}>
                    <span style={{ color: 'var(--accent-emerald)' }}>Completed: </span>
                    <strong style={{ fontSize: '16px' }}>{uploadQueue.filter(f => f.status === 'completed').length}</strong>
                  </div>
                  <div style={{ fontSize: '13px' }}>
                    <span style={{ color: 'var(--accent-rose)' }}>Failed: </span>
                    <strong style={{ fontSize: '16px' }}>{uploadQueue.filter(f => f.status === 'failed').length}</strong>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: '8px', marginLeft: 'auto' }}>
                  <button 
                    className="btn-primary" 
                    onClick={startQueueUpload} 
                    disabled={isUploading || uploadQueue.filter(f => f.status === 'queued').length === 0}
                  >
                    {isUploading ? <Loader size={16} className="animate-spin" /> : <Upload size={16} />}
                    <span>Start Upload</span>
                  </button>
                  <button className="btn-secondary" onClick={clearCompleted} disabled={isUploading}>
                    <span>Clear Finished</span>
                  </button>
                </div>
              </div>
            )}

            {/* Drop Zone */}
            <div 
              className="drop-zone"
              onDragOver={e => e.preventDefault()}
              onDrop={handleDrop}
              onClick={() => document.getElementById('file-input').click()}
            >
              <input 
                id="file-input"
                type="file" 
                multiple 
                style={{ display: 'none' }} 
                onChange={handleFileSelection}
              />
              <div className="drop-zone-icon">
                <Upload size={32} />
              </div>
              <div>
                <p style={{ fontSize: '16px', fontWeight: '600', color: 'var(--text-primary)' }}>Drag and drop files here or click to browse</p>
                <p style={{ fontSize: '13px', color: 'var(--text-muted)', marginTop: '4px' }}>Supports PDFs, scanned documents, PNG, JPG (Max 100MB per file)</p>
              </div>
            </div>

            {/* Queue List */}
            {uploadQueue.length > 0 && (
              <div className="glass-panel" style={{ overflow: 'hidden' }}>
                <div style={{ background: 'rgba(255,255,255,0.02)', padding: '14px 20px', borderBottom: '1px solid var(--border-color)', fontWeight: '600', fontSize: '14px' }}>
                  Upload & Processing Queue
                </div>
                <div style={{ maxHeight: '400px', overflowY: 'auto' }}>
                  {uploadQueue.map((item) => (
                    <div key={item.id} className="upload-row">
                      <div style={{ color: 'var(--accent-cyan)', background: 'rgba(6, 182, 212, 0.05)', padding: '8px', borderRadius: '8px' }}>
                        <FileText size={18} />
                      </div>
                      
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', overflow: 'hidden' }}>
                        <span style={{ fontSize: '14px', fontWeight: '500', textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap' }} title={item.file_name}>
                          {item.file_name}
                        </span>
                        <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                          {formatBytes(item.file_size)}
                        </span>
                      </div>

                      {/* Progress Bar & Status Description */}
                      <div style={{ width: '220px', paddingRight: '20px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', marginBottom: '4px' }}>
                          <span style={{ 
                            color: item.status === 'completed' ? 'var(--accent-emerald)' : 
                                   item.status === 'failed' ? 'var(--accent-rose)' :
                                   item.status === 'uploading' ? 'var(--accent-cyan)' :
                                   item.status === 'processing' ? 'var(--accent-cyan)' : 'var(--text-muted)'
                          }}>
                            {item.status === 'queued' && 'Queued'}
                            {item.status === 'uploading' && `Uploading: ${item.progress}%`}
                            {item.status === 'processing' && 'Extracting text & running OCR...'}
                            {item.status === 'completed' && 'Completed'}
                            {item.status === 'failed' && `Failed: ${item.error || 'Unknown error'}`}
                          </span>
                        </div>
                        <div style={{ height: '6px', background: 'rgba(255,255,255,0.05)', borderRadius: '3px', overflow: 'hidden' }}>
                          <div 
                            style={{ 
                              height: '100%', 
                              width: `${item.progress || (item.status === 'completed' ? 100 : 0)}%`, 
                              background: item.status === 'failed' ? 'var(--accent-rose)' : 
                                          item.status === 'completed' ? 'var(--accent-emerald)' : 'var(--accent-cyan)', 
                              transition: 'width 0.3s ease' 
                            }}
                          ></div>
                        </div>
                      </div>

                      <div>
                        {item.status === 'completed' && <span className="status-badge status-completed"><CheckCircle size={14} /> Done</span>}
                        {item.status === 'failed' && <span className="status-badge status-failed"><AlertCircle size={14} /> Error</span>}
                        {item.status === 'processing' && (
                          <span className="status-badge status-processing">
                            <span className="pulse-dot" style={{ marginRight: '6px' }}></span> Processing
                          </span>
                        )}
                        {item.status === 'uploading' && (
                          <span className="status-badge status-processing">
                            <Loader size={14} className="animate-spin" style={{ color: 'var(--accent-cyan)' }} /> Uploading
                          </span>
                        )}
                        {item.status === 'queued' && <span className="status-badge status-pending"><Clock size={14} /> Ready</span>}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* --- TAB: SYSTEM AUDIT LOGS --- */}
        {activeTab === 'logs' && (
          <div className="animate-fade-in" style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
            <div>
              <h1 style={{ fontSize: '28px', fontWeight: '700', marginBottom: '6px' }}>System Audit Trail</h1>
              <p style={{ color: 'var(--text-secondary)', fontSize: '14px' }}>Security audit trail recording user and worker indexing operations.</p>
            </div>

            <div className="glass-panel" style={{ overflow: 'hidden' }}>
              {logsLoading ? (
                <div style={{ padding: '60px', textAlign: 'center', color: 'var(--text-secondary)' }}>
                  <Loader size={36} className="animate-spin" style={{ color: 'var(--accent-cyan)', margin: '0 auto 16px auto' }} />
                  <span>Loading audit logs...</span>
                </div>
              ) : logs.length > 0 ? (
                <table className="custom-table">
                  <thead>
                    <tr>
                      <th>Timestamp</th>
                      <th>User</th>
                      <th>Role</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {logs.map((log) => (
                      <tr key={log.log_id}>
                        <td style={{ color: 'var(--text-secondary)' }}>{formatDate(log.timestamp)}</td>
                        <td>
                          <div style={{ display: 'flex', flexDirection: 'column' }}>
                            <span style={{ fontWeight: '500' }}>{log.user_name || 'System Worker'}</span>
                            <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>{log.user_email || 'worker@dataarchive.local'}</span>
                          </div>
                        </td>
                        <td>
                          <span style={{ fontSize: '11px', color: 'var(--accent-cyan)', fontWeight: '600', textTransform: 'uppercase' }}>
                            {log.user_role || 'Worker'}
                          </span>
                        </td>
                        <td style={{ fontWeight: '500' }}>{log.action}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <div style={{ padding: '60px', textAlign: 'center', color: 'var(--text-secondary)' }}>
                  No logs recorded in the system yet.
                </div>
              )}
            </div>
          </div>
        )}

        {/* --- TAB: USERS LIST (Admin Only) --- */}
        {activeTab === 'users' && (
          <div className="animate-fade-in" style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <div>
                <h1 style={{ fontSize: '28px', fontWeight: '700', marginBottom: '6px' }}>User Operations Portal</h1>
                <p style={{ color: 'var(--text-secondary)', fontSize: '14px' }}>Manage employee access levels and permissions.</p>
              </div>
              <button className="btn-primary" onClick={() => { setShowRegisterModal(true); setRegError(''); setRegSuccess(''); }}>
                <UserPlus size={16} />
                <span>Add User</span>
              </button>
            </div>

            <div className="glass-panel" style={{ overflow: 'hidden' }}>
              {usersLoading ? (
                <div style={{ padding: '60px', textAlign: 'center', color: 'var(--text-secondary)' }}>
                  <Loader size={36} className="animate-spin" style={{ color: 'var(--accent-cyan)', margin: '0 auto 16px auto' }} />
                  <span>Loading user data...</span>
                </div>
              ) : usersList.length > 0 ? (
                <table className="custom-table">
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Email</th>
                      <th>Registered At</th>
                      <th>Access Role</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {usersList.map((usr) => (
                      <tr key={usr.user_id}>
                        <td style={{ fontWeight: '500' }}>{usr.name}</td>
                        <td style={{ color: 'var(--text-secondary)' }}>{usr.email}</td>
                        <td style={{ color: 'var(--text-muted)' }}>{formatDate(usr.created_at)}</td>
                        <td>
                          <select 
                            className="input-field" 
                            style={{ width: '130px', padding: '6px 12px' }}
                            value={usr.role}
                            onChange={e => handleUpdateRole(usr.user_id, e.target.value)}
                            disabled={usr.email === 'admin@dataarchive.com'} // Disable changing root admin
                          >
                            <option value="Admin">Admin</option>
                            <option value="Editor">Editor</option>
                            <option value="Viewer">Viewer</option>
                            <option value="Auditor">Auditor</option>
                          </select>
                        </td>
                        <td>
                          {usr.email !== 'admin@dataarchive.com' && (
                            <button 
                              onClick={() => handleDeleteUser(usr.user_id)}
                              style={{ background: 'transparent', border: '1px solid rgba(244, 63, 94, 0.2)', color: 'var(--accent-rose)', cursor: 'pointer', padding: '6px 8px', borderRadius: '6px', display: 'inline-flex', alignItems: 'center' }}
                              title="Delete user"
                            >
                              <Trash2 size={14} />
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <div style={{ padding: '60px', textAlign: 'center', color: 'var(--text-secondary)' }}>
                  No registered users found.
                </div>
              )}
            </div>
          </div>
        )}

      </main>

      {/* --- SIDE DETAILS DRAWER --- */}
      {selectedFile && (
        <div className="drawer-overlay" onClick={() => setSelectedFile(null)}>
          <div className="drawer" onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--border-color)', paddingBottom: '20px' }}>
              <span className={`badge badge-${(selectedFile.category || 'General').toLowerCase()}`}>
                {selectedFile.category || 'General'}
              </span>
              <button 
                onClick={() => setSelectedFile(null)} 
                style={{ background: 'transparent', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', marginLeft: 'auto' }}
              >
                <X size={20} />
              </button>
            </div>

            <div>
              <h2 style={{ fontSize: '20px', fontWeight: '700', wordBreak: 'break-all', marginBottom: '8px' }}>
                {selectedFile.file_name}
              </h2>
              <span style={{ fontSize: '13px', color: 'var(--text-muted)' }}>
                Size: {formatBytes(selectedFile.file_size)} • Type: {selectedFile.file_type.toUpperCase()}
              </span>
            </div>

            {/* AI Summary Block */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <h4 style={{ fontSize: '14px', fontWeight: '600', color: 'var(--accent-cyan)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>AI Document Summary</h4>
              {selectedFile.summary ? (
                <div style={{ padding: '16px', background: 'rgba(255,255,255,0.02)', borderLeft: '3px solid var(--accent-cyan)', borderRadius: '0 8px 8px 0', fontSize: '14px', lineHeight: '1.6', color: 'var(--text-primary)' }}>
                  {selectedFile.summary}
                </div>
              ) : (
                <div style={{ fontStyle: 'italic', fontSize: '14px', color: 'var(--text-muted)' }}>
                  Analyzing file... Extraction and summary has not completed.
                </div>
              )}
            </div>

            {/* Keywords */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <h4 style={{ fontSize: '14px', fontWeight: '600', color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Extracted Keywords</h4>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                {selectedFile.keyword ? (
                  selectedFile.keyword.split(',').map((kw, idx) => (
                    <button 
                      key={idx}
                      className="badge badge-general"
                      style={{ border: '1px solid rgba(255, 255, 255, 0.1)', cursor: 'pointer', background: 'rgba(255,255,255,0.03)' }}
                      onClick={() => {
                        setSearchQuery(kw.trim());
                        setSelectedFile(null);
                        executeSearch();
                      }}
                    >
                      {kw.trim()}
                    </button>
                  ))
                ) : (
                  <span style={{ fontSize: '13px', color: 'var(--text-muted)' }}>No keywords extracted yet.</span>
                )}
              </div>
            </div>

            {/* Metadata Info */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', background: 'rgba(255,255,255,0.01)', padding: '16px', borderRadius: '12px', border: '1px solid var(--border-color)', fontSize: '13px' }}>
              <div>
                <span style={{ color: 'var(--text-muted)' }}>Author:</span>
                <p style={{ fontWeight: '500', color: 'var(--text-primary)', marginTop: '4px' }}>{selectedFile.author || 'Unknown'}</p>
              </div>
              <div>
                <span style={{ color: 'var(--text-muted)' }}>Upload Date:</span>
                <p style={{ fontWeight: '500', color: 'var(--text-primary)', marginTop: '4px' }}>{formatDate(selectedFile.uploaded_date)}</p>
              </div>
            </div>

            {/* Actions Panel */}
            <div style={{ display: 'flex', gap: '12px', marginTop: '10px' }}>
              <a 
                href={`${API_URL}/api/files/download/${selectedFile.file_id}`} 
                download
                className="btn-primary"
                style={{ flexGrow: 1, textDecoration: 'none', justifyContent: 'center' }}
              >
                <Download size={16} />
                <span>Download Document</span>
              </a>

              {(user.role === 'Admin' || user.role === 'Editor') && (
                <button 
                  onClick={() => handleDeleteFile(selectedFile.file_id)}
                  className="btn-secondary" 
                  style={{ color: 'var(--accent-rose)', borderColor: 'rgba(244, 63, 94, 0.2)' }}
                >
                  <Trash2 size={16} />
                </button>
              )}
            </div>

            {/* Full text content dropdown */}
            <div style={{ marginTop: '10px', borderTop: '1px solid var(--border-color)', paddingTop: '20px' }}>
              <button 
                className="btn-secondary" 
                style={{ width: '100%', justifyContent: 'space-between', padding: '12px' }}
                onClick={() => {
                  setShowTextPanel(!showTextPanel);
                }}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <FileText size={16} />
                  <span>View Raw Extracted Text</span>
                </span>
                <ChevronRight size={16} style={{ transform: showTextPanel ? 'rotate(90deg)' : 'none', transition: 'transform 0.2s' }} />
              </button>

              {showTextPanel && (
                <div style={{ marginTop: '12px', background: 'rgba(0, 0, 0, 0.2)', border: '1px solid var(--border-color)', borderRadius: '8px', padding: '16px', maxHeight: '300px', overflowY: 'auto', fontSize: '13px', lineHeight: '1.6', fontFamily: 'monospace', whiteSpace: 'pre-wrap', color: 'var(--text-secondary)' }}>
                  {selectedFileText}
                </div>
              )}
            </div>

          </div>
        </div>
      )}

      {/* --- REGISTRATION MODAL --- */}
      {showRegisterModal && (
        <div className="modal-overlay" onClick={() => setShowRegisterModal(false)}>
          <div className="modal-content" onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2 style={{ fontSize: '20px', fontWeight: '700' }}>Register New User</h2>
              <button 
                onClick={() => setShowRegisterModal(false)} 
                style={{ background: 'transparent', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer' }}
              >
                <X size={20} />
              </button>
            </div>

            {regError && (
              <div style={{ display: 'flex', gap: '8px', padding: '12px 16px', background: 'rgba(244, 63, 94, 0.1)', border: '1px solid rgba(244, 63, 94, 0.2)', color: 'var(--accent-rose)', borderRadius: '8px', fontSize: '14px' }}>
                <AlertCircle size={18} style={{ flexShrink: 0 }} />
                <span>{regError}</span>
              </div>
            )}

            {regSuccess && (
              <div style={{ display: 'flex', gap: '8px', padding: '12px 16px', background: 'rgba(16, 185, 129, 0.1)', border: '1px solid rgba(16, 185, 129, 0.2)', color: 'var(--accent-emerald)', borderRadius: '8px', fontSize: '14px' }}>
                <CheckCircle size={18} style={{ flexShrink: 0 }} />
                <span>{regSuccess}</span>
              </div>
            )}

            <form onSubmit={handleRegisterUser} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <label style={{ fontSize: '13px', fontWeight: '500', color: 'var(--text-secondary)' }}>Full Name</label>
                <input 
                  type="text" 
                  className="input-field" 
                  value={regName} 
                  onChange={e => setRegName(e.target.value)} 
                  placeholder="John Doe"
                  required 
                />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <label style={{ fontSize: '13px', fontWeight: '500', color: 'var(--text-secondary)' }}>Email Address</label>
                <input 
                  type="email" 
                  className="input-field" 
                  value={regEmail} 
                  onChange={e => setRegEmail(e.target.value)} 
                  placeholder="user@company.com"
                  required 
                />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <label style={{ fontSize: '13px', fontWeight: '500', color: 'var(--text-secondary)' }}>Password</label>
                <input 
                  type="password" 
                  className="input-field" 
                  value={regPassword} 
                  onChange={e => setRegPassword(e.target.value)} 
                  placeholder="Min 6 characters"
                  required 
                />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <label style={{ fontSize: '13px', fontWeight: '500', color: 'var(--text-secondary)' }}>Assign Role</label>
                <select 
                  className="input-field" 
                  value={regRole} 
                  onChange={e => setRegRole(e.target.value)}
                >
                  <option value="Viewer">Viewer</option>
                  <option value="Editor">Editor</option>
                  <option value="Auditor">Auditor</option>
                  <option value="Admin">Admin</option>
                </select>
              </div>
              <button type="submit" className="btn-primary" style={{ justifyContent: 'center', marginTop: '8px' }}>
                <UserPlus size={16} />
                <span>Create User Account</span>
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
