import os
import sys
import time
import json
import re
import sqlite3
import urllib.request
import urllib.error
from pathlib import Path
from dotenv import load_dotenv

# Load env variables from parent directory
env_path = Path(__file__).resolve().parent.parent / '.env'
load_dotenv(dotenv_path=env_path)

# Third party imports with safety check
try:
    import pypdf
except ImportError:
    pypdf = None

try:
    import pdfplumber
except ImportError:
    pdfplumber = None

try:
    import pytesseract
    from PIL import Image
except ImportError:
    pytesseract = None
    Image = None

try:
    import boto3
    from botocore.client import Config
except ImportError:
    boto3 = None

try:
    import psycopg2
except ImportError:
    psycopg2 = None

try:
    from google import genai
    from google.genai import types
except ImportError:
    genai = None

# Globals & Fallbacks
db_conn = None
is_sqlite = False
s3_client = None
is_local_storage = False
is_opensearch_offline = False
backend_api_url = 'http://localhost:' + os.getenv('PORT', '5000')

# Local upload directory path for fallback
uploads_dir = Path(__file__).resolve().parent.parent / 'backend' / 'uploads'

# Stop words list for basic offline NLP
STOP_WORDS = set([
    'the', 'and', 'a', 'of', 'to', 'is', 'in', 'that', 'it', 'for', 'on', 'with', 'as', 'at', 'by', 'an', 'be',
    'this', 'are', 'from', 'or', 'was', 'but', 'not', 'your', 'we', 'our', 'you', 'he', 'she', 'they', 'them',
    'their', 'its', 'will', 'can', 'has', 'have', 'had', 'been', 'which', 'who', 'about', 'would', 'there',
    'their', 'what', 'some', 'if', 'more', 'so', 'up', 'out', 'into', 'no', 'only', 'other', 'new', 'some'
])

def init_connections():
    global db_conn, is_sqlite, s3_client, is_local_storage, is_opensearch_offline
    
    # 1. DB connection
    pg_host = os.getenv('DB_HOST', 'localhost')
    pg_port = os.getenv('DB_PORT', '5432')
    pg_user = os.getenv('DB_USER', 'postgres')
    pg_pass = os.getenv('DB_PASSWORD', 'postgres')
    pg_db = os.getenv('DB_NAME', 'dataarchive')
    
    if psycopg2:
        try:
            print("Worker connecting to PostgreSQL...")
            db_conn = psycopg2.connect(
                host=pg_host,
                port=pg_port,
                user=pg_user,
                password=pg_pass,
                database=pg_db
            )
            db_conn.autocommit = True
            print("Worker successfully connected to PostgreSQL.")
        except Exception as e:
            print(f"Worker PostgreSQL connection failed: {e}. Falling back to SQLite3.")
            is_sqlite = True
    else:
        print("psycopg2-binary not installed. Falling back to SQLite3.")
        is_sqlite = True
        
    if is_sqlite:
        sqlite_path = Path(__file__).resolve().parent.parent / 'database.sqlite'
        try:
            db_conn = sqlite3.connect(str(sqlite_path))
            print(f"Worker connected to SQLite DB: {sqlite_path}")
        except Exception as e:
            print(f"Failed to connect to SQLite DB: {e}")
            sys.exit(1)
            
    # 2. MinIO / S3 Connection
    endpoint = os.getenv('MINIO_ENDPOINT', 'localhost')
    port = os.getenv('MINIO_PORT', '9000')
    access_key = os.getenv('MINIO_ACCESS_KEY', 'minioadmin')
    secret_key = os.getenv('MINIO_SECRET_KEY', 'minioadmin')
    use_ssl = os.getenv('MINIO_USE_SSL', 'false').lower() == 'true'
    
    if boto3:
        try:
            print("Worker connecting to MinIO...")
            s3_client = boto3.client(
                's3',
                endpoint_url=f"http{'s' if use_ssl else ''}://{endpoint}:{port}",
                aws_access_key_id=access_key,
                aws_secret_access_key=secret_key,
                config=Config(signature_version='s3v4', connect_timeout=2, retries={'max_attempts': 1}),
                region_name='us-east-1'
            )
            # Test connection
            s3_client.list_buckets()
            print("Worker successfully connected to MinIO.")
        except Exception as e:
            print(f"Worker MinIO connection failed: {e}. Falling back to local disk storage.")
            is_local_storage = True
    else:
        print("boto3 not installed. Falling back to local disk storage.")
        is_local_storage = True

def get_db_cursor():
    if is_sqlite:
        return db_conn.cursor()
    else:
        return db_conn.cursor()

def fetch_pending_files():
    cur = get_db_cursor()
    try:
        if is_sqlite:
            cur.execute("SELECT file_id, file_name, file_type, storage_path FROM files WHERE status = 'pending' LIMIT 5")
        else:
            cur.execute("SELECT file_id, file_name, file_type, storage_path FROM files WHERE status = 'pending' LIMIT 5")
        return cur.fetchall()
    except Exception as e:
        print(f"Error fetching pending files: {e}")
        return []
    finally:
        cur.close()

def update_file_status(file_id, status):
    cur = get_db_cursor()
    try:
        cur.execute("UPDATE files SET status = ? WHERE file_id = ?" if is_sqlite else "UPDATE files SET status = %s WHERE file_id = %s", (status, file_id))
        if is_sqlite:
            db_conn.commit()
    except Exception as e:
        print(f"Error updating status for {file_id}: {e}")
    finally:
        cur.close()

def notify_backend_status(file_id, status, progress=0):
    """Notify the Node.js backend via HTTP so it can broadcast Socket.IO events to the frontend."""
    try:
        payload = json.dumps({'file_id': file_id, 'status': status, 'progress': progress}).encode('utf-8')
        req = urllib.request.Request(
            f"{backend_api_url}/api/worker/status",
            data=payload,
            headers={'Content-Type': 'application/json'},
            method='POST'
        )
        with urllib.request.urlopen(req, timeout=5) as response:
            response.read()
    except Exception as e:
        print(f"Backend notification failed (non-critical): {e}")

def save_metadata(file_id, summary, keywords, author, category):
    cur = get_db_cursor()
    try:
        # Check if metadata exists
        query_check = "SELECT metadata_id FROM metadata WHERE file_id = ?" if is_sqlite else "SELECT metadata_id FROM metadata WHERE file_id = %s"
        cur.execute(query_check, (file_id,))
        exists = cur.fetchone()
        
        meta_id = f"meta-{int(time.time())}-{file_id[:8]}" if is_sqlite else None
        
        if exists:
            query_update = """
                UPDATE metadata 
                SET summary = ?, keyword = ?, author = ?, category = ? 
                WHERE file_id = ?
            """ if is_sqlite else """
                UPDATE metadata 
                SET summary = %s, keyword = %s, author = %s, category = %s 
                WHERE file_id = %s
            """
            cur.execute(query_update, (summary, keywords, author, category, file_id))
        else:
            if is_sqlite:
                query_insert = """
                    INSERT INTO metadata (metadata_id, file_id, summary, keyword, author, category, created_date)
                    VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
                """
                cur.execute(query_insert, (meta_id, file_id, summary, keywords, author, category))
            else:
                query_insert = """
                    INSERT INTO metadata (metadata_id, file_id, summary, keyword, author, category, created_date)
                    VALUES (gen_random_uuid(), %s, %s, %s, %s, %s, NOW())
                """
                cur.execute(query_insert, (file_id, summary, keywords, author, category))
                
        if is_sqlite:
            db_conn.commit()
        print(f"Saved metadata for {file_id}.")
    except Exception as e:
        print(f"Error saving metadata for {file_id}: {e}")
    finally:
        cur.close()

def save_extracted_text(file_id, text_content):
    cur = get_db_cursor()
    try:
        query_check = "SELECT file_id FROM extracted_text WHERE file_id = ?" if is_sqlite else "SELECT file_id FROM extracted_text WHERE file_id = %s"
        cur.execute(query_check, (file_id,))
        exists = cur.fetchone()
        
        if exists:
            query_update = "UPDATE extracted_text SET text_content = ? WHERE file_id = ?" if is_sqlite else "UPDATE extracted_text SET text_content = %s WHERE file_id = %s"
            cur.execute(query_update, (text_content, file_id))
        else:
            query_insert = "INSERT INTO extracted_text (file_id, text_content) VALUES (?, ?)" if is_sqlite else "INSERT INTO extracted_text (file_id, text_content) VALUES (%s, %s)"
            cur.execute(query_insert, (file_id, text_content))
            
        if is_sqlite:
            db_conn.commit()
    except Exception as e:
        print(f"Error saving extracted text for {file_id}: {e}")
    finally:
        cur.close()

def notify_backend_metadata(file_id, text_content, summary, keywords, author, category):
    """Notify the Node.js backend with metadata so it can index & broadcast Socket.IO completion event."""
    try:
        payload = json.dumps({
            'file_id': file_id,
            'text_content': text_content[:50000],  # Cap text to avoid huge payloads
            'summary': summary,
            'keywords': keywords.split(', ') if isinstance(keywords, str) else keywords,
            'author': author,
            'category': category
        }).encode('utf-8')
        req = urllib.request.Request(
            f"{backend_api_url}/api/worker/metadata",
            data=payload,
            headers={'Content-Type': 'application/json'},
            method='POST'
        )
        with urllib.request.urlopen(req, timeout=10) as response:
            response.read()
        print(f"Backend notified of metadata completion for {file_id}.")
    except Exception as e:
        print(f"Backend metadata notification failed (non-critical): {e}")

def index_in_opensearch(file_id, file_name, text_content, summary, author, category, keywords):
    global is_opensearch_offline
    if is_opensearch_offline:
        return
        
    opensearch_node = os.getenv('OPENSEARCH_NODE', 'http://localhost:9200')
    index_name = os.getenv('OPENSEARCH_INDEX', 'documents')
    
    url = f"{opensearch_node}/{index_name}/_doc/{file_id}"
    doc_body = {
        "file_id": file_id,
        "file_name": file_name,
        "text_content": text_content,
        "summary": summary,
        "author": author,
        "category": category,
        "keywords": keywords,
        "uploaded_date": time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
    }
    
    req_data = json.dumps(doc_body).encode('utf-8')
    req = urllib.request.Request(
        url,
        data=req_data,
        headers={'Content-Type': 'application/json'},
        method='PUT'
    )
    
    try:
        with urllib.request.urlopen(req, timeout=5) as response:
            res = response.read().decode('utf-8')
            print(f"Indexed document {file_id} in OpenSearch.")
    except Exception as e:
        print(f"OpenSearch indexing failed: {e}. OpenSearch is offline or index missing. Skipping.")
        is_opensearch_offline = True

def download_file_bytes(storage_path):
    if storage_path.startswith('local://') or is_local_storage:
        key = storage_path.replace('local://', '')
        local_path = uploads_dir / key
        if not local_path.exists():
            raise FileNotFoundError(f"Local file not found: {local_path}")
        with open(local_path, 'rb') as f:
            return f.read(), local_path
    else:
        parts = storage_path.replace('s3://', '').split('/')
        bucket = parts[0]
        key = '/'.join(parts[1:])
        
        # Save S3 object to a temp file
        temp_path = Path(__file__).resolve().parent / f"temp_{key}"
        s3_client.download_file(bucket, key, str(temp_path))
        with open(temp_path, 'rb') as f:
            data = f.read()
        return data, temp_path

def clean_temp_file(temp_path):
    # Only delete if it's a temp file created in the worker folder
    if temp_path.exists() and temp_path.name.startswith("temp_"):
        try:
            temp_path.unlink()
        except Exception:
            pass

# --- EXTRACT TEXT ---

def extract_text_from_pdf(file_path):
    text = ""
    
    # 1. Try pdfplumber
    if pdfplumber:
        try:
            with pdfplumber.open(file_path) as pdf:
                for page in pdf.pages:
                    page_text = page.extract_text()
                    if page_text:
                        text += page_text + "\n"
            if len(text.strip()) > 100:
                print("Extracted text successfully using pdfplumber.")
                return text
        except Exception as e:
            print(f"pdfplumber extraction failed: {e}")
            
    # 2. Try pypdf fallback
    if pypdf:
        try:
            reader = pypdf.PdfReader(file_path)
            pypdf_text = ""
            for page in reader.pages:
                page_text = page.extract_text()
                if page_text:
                    pypdf_text += page_text + "\n"
            if len(pypdf_text.strip()) > 100:
                print("Extracted text successfully using pypdf.")
                return pypdf_text
        except Exception as e:
            print(f"pypdf extraction failed: {e}")
            
    # 3. If digital text is not found (scanned PDF), try to extract images and OCR them
    if pytesseract:
        print("Scanned PDF detected. Attempting image extraction and OCR...")
        ocr_text = ""
        try:
            reader = pypdf.PdfReader(file_path)
            for page_num, page in enumerate(reader.pages):
                for image_file_object in page.images:
                    try:
                        # Extract image bytes and load into Pillow
                        img_data = image_file_object.data
                        img_name = image_file_object.name
                        
                        temp_img_path = Path(__file__).resolve().parent / f"temp_img_{page_num}_{img_name}"
                        with open(temp_img_path, 'wb') as f:
                            f.write(img_data)
                            
                        with Image.open(temp_img_path) as img:
                            ocr_text += pytesseract.image_to_string(img) + "\n"
                            
                        temp_img_path.unlink()
                    except Exception as img_err:
                        print(f"Failed to OCR page image: {img_err}")
            if len(ocr_text.strip()) > 50:
                print("Extracted text successfully using pypdf image extraction + Tesseract OCR.")
                return ocr_text
        except Exception as e:
            print(f"PDF Image OCR failed: {e}")
            
    return text

def extract_text_from_image(file_path):
    if pytesseract and Image:
        try:
            print(f"Running Tesseract OCR on image: {file_path}")
            with Image.open(file_path) as img:
                return pytesseract.image_to_string(img)
        except Exception as e:
            print(f"OCR error: {e}. Check if Tesseract is installed and in PATH.")
            return f"[OCR ERROR: {e}]"
    else:
        return "[OCR Not available. Install pytesseract and Pillow.]"

def extract_document_text(file_path, file_type):
    file_type = file_type.lower()
    if file_type == 'pdf':
        return extract_text_from_pdf(file_path)
    elif file_type in ['png', 'jpg', 'jpeg', 'tiff', 'bmp']:
        return extract_text_from_image(file_path)
    else:
        # Fallback to plain text read
        try:
            with open(file_path, 'r', encoding='utf-8', errors='ignore') as f:
                return f.read()
        except Exception as e:
            return f"[Unsupported file type or read error: {e}]"

# --- NLP PROCESSING ---

def get_offline_keywords(text, count=10):
    words = re.findall(r'\b[a-zA-Z]{4,}\b', text.lower())
    freq = {}
    for word in words:
        if word not in STOP_WORDS:
            freq[word] = freq.get(word, 0) + 1
    sorted_words = sorted(freq.items(), key=lambda x: x[1], reverse=True)
    return [word for word, f in sorted_words[:count]]

def get_offline_summary(text, count=3):
    sentences = re.split(r'(?<=[.!?])\s+', text)
    sentences = [s.strip() for s in sentences if len(s.strip()) > 15]
    if len(sentences) <= count:
        return " ".join(sentences)
        
    # Score words
    words = re.findall(r'\b[a-zA-Z]{4,}\b', text.lower())
    freq = {}
    for word in words:
        if word not in STOP_WORDS:
            freq[word] = freq.get(word, 0) + 1
            
    # Score sentences
    scores = []
    for sentence in sentences:
        s_words = re.findall(r'\b[a-zA-Z]{4,}\b', sentence.lower())
        score = sum(freq.get(w, 0) for w in s_words)
        # Normalize by length
        if len(s_words) > 0:
            score = score / len(s_words)
        scores.append((sentence, score))
        
    scores.sort(key=lambda x: x[1], reverse=True)
    best_sentences = [s for s, score in scores[:count]]
    return " ".join(best_sentences)

def get_offline_category(text):
    text_lower = text.lower()
    
    categories = {
        'Invoice': ['invoice', 'billing', 'payment', 'receipt', 'amount due', 'tax invoice', 'payable', 'subtotal'],
        'Agreement': ['agreement', 'contract', 'parties', 'hereby', 'covenant', 'signatory', 'term of use', 'confidentiality'],
        'Resume': ['resume', 'curriculum vitae', 'education', 'skills', 'experience', 'employment', 'certificates', 'work experience'],
        'Manual': ['manual', 'user guide', 'instruction', 'operating', 'troubleshooting', 'specifications', 'installation'],
        'Report': ['report', 'project analysis', 'financial statement', 'quarterly', 'summary report', 'executive summary', 'findings', 'data analysis']
    }
    
    scores = {}
    for cat, keywords in categories.items():
        score = sum(text_lower.count(kw) for kw in keywords)
        scores[cat] = score
        
    max_cat = max(scores.items(), key=lambda x: x[1])
    if max_cat[1] > 2:
        return max_cat[0]
    return 'General'

def extract_metadata_and_analyze(text, file_name):
    gemini_key = os.getenv('GEMINI_API_KEY')
    
    # Check if Gemini key exists and client library imported
    if gemini_key and genai:
        try:
            print("Using Gemini API for smart metadata extraction...")
            client = genai.Client(api_key=gemini_key)
            prompt = f"""
            Analyze the following document content extracted from a file named '{file_name}'.
            Extract and return a JSON object with:
            - "summary": A brief 2-3 sentence summary of the document contents.
            - "keywords": A list of the 5-8 most relevant keywords or technical terms.
            - "author": The likely author or organizing body of the document (or "Unknown" if not found).
            - "category": Categorize the document into exactly one of: "Invoice", "Agreement", "Resume", "Manual", "Report", or "General".
            
            Document Text:
            {text[:8000]}
            """
            
            response = client.models.generate_content(
                model='gemini-2.5-flash',
                contents=prompt,
                config=types.GenerateContentConfig(
                    response_mime_type="application/json"
                )
            )
            
            data = json.loads(response.text)
            return {
                'summary': data.get('summary', ''),
                'keywords': ", ".join(data.get('keywords', [])),
                'author': data.get('author', 'Unknown'),
                'category': data.get('category', 'General')
            }
        except Exception as e:
            print(f"Gemini API analysis failed: {e}. Falling back to offline heuristics.")
            
    # Offline heuristics fallback
    print("Using local heuristics for document analysis...")
    summary = get_offline_summary(text)
    keywords = get_offline_keywords(text)
    category = get_offline_category(text)
    
    # Try simple author heuristic
    author = "Unknown"
    author_match = re.search(r'(?i)(?:author|prepared by|created by):\s*([^\n\r]+)', text)
    if author_match:
        author = author_match.group(1).strip()[:100]
        
    return {
        'summary': summary,
        'keywords': ", ".join(keywords),
        'author': author,
        'category': category
    }

# --- MAIN LOOP ---

def process_file(file_id, file_name, file_type, storage_path):
    print(f"\n--- Processing File: {file_name} ({file_id}) ---")
    update_file_status(file_id, 'processing')
    notify_backend_status(file_id, 'processing', 10)
    
    temp_path = None
    try:
        # 1. Download file bytes
        file_bytes, temp_path = download_file_bytes(storage_path)
        print(f"Downloaded {len(file_bytes)} bytes.")
        notify_backend_status(file_id, 'processing', 25)
        
        # 2. Extract Text
        text_content = extract_document_text(temp_path, file_type)
        if not text_content or text_content.strip() == "":
            text_content = f"[Empty Document: {file_name}]"
            
        print(f"Extracted {len(text_content)} characters.")
        notify_backend_status(file_id, 'processing', 50)
        
        # 3. Analyze content (summary, keywords, categorization, author)
        analysis = extract_metadata_and_analyze(text_content, file_name)
        notify_backend_status(file_id, 'processing', 75)
        
        # 4. Save to Database
        save_metadata(
            file_id=file_id,
            summary=analysis['summary'],
            keywords=analysis['keywords'],
            author=analysis['author'],
            category=analysis['category']
        )
        
        save_extracted_text(file_id, text_content)
        
        # 5. Index in OpenSearch
        index_in_opensearch(
            file_id=file_id,
            file_name=file_name,
            text_content=text_content,
            summary=analysis['summary'],
            author=analysis['author'],
            category=analysis['category'],
            keywords=analysis['keywords']
        )
        
        # 6. Notify backend API (triggers Socket.IO broadcast + server-side indexing)
        notify_backend_metadata(
            file_id=file_id,
            text_content=text_content,
            summary=analysis['summary'],
            keywords=analysis['keywords'],
            author=analysis['author'],
            category=analysis['category']
        )
        
        # 7. Complete status
        update_file_status(file_id, 'completed')
        notify_backend_status(file_id, 'completed', 100)
        print(f"Successfully processed {file_name}.")
        
    except Exception as e:
        print(f"Failed to process {file_name}: {e}")
        import traceback
        traceback.print_exc()
        update_file_status(file_id, 'failed')
        notify_backend_status(file_id, 'failed', 0)
        
    finally:
        if temp_path:
            clean_temp_file(temp_path)

def main():
    print("Document Indexing Worker started.")
    init_connections()
    
    # Make sure uploads dir exists
    if not uploads_dir.exists():
        uploads_dir.mkdir(parents=True, exist_ok=True)
        
    print("Waiting for pending documents...")
    while True:
        try:
            pending_files = fetch_pending_files()
            if pending_files:
                for file_info in pending_files:
                    file_id, file_name, file_type, storage_path = file_info
                    process_file(file_id, file_name, file_type, storage_path)
            else:
                # Sleep briefly if no pending files
                time.sleep(3)
        except KeyboardInterrupt:
            print("\nWorker shutting down.")
            break
        except Exception as e:
            print(f"Error in main loop: {e}")
            time.sleep(5)

if __name__ == '__main__':
    main()
