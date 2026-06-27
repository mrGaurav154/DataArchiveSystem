const { Client } = require('@opensearch-project/opensearch');
const path = require('path');
const { getDb, getIsSQLite } = require('./db');
require('dotenv').config({ path: path.join(__dirname, '../.env') });

let openSearchClient;
let isOpenSearchFallback = false;

async function initSearch() {
  const node = process.env.OPENSEARCH_NODE || 'http://localhost:9200';
  const indexName = process.env.OPENSEARCH_INDEX || 'documents';

  openSearchClient = new Client({
    node: node,
    ssl: {
      rejectUnauthorized: false
    }
  });

  try {
    console.log('Attempting to connect to OpenSearch...');
    // Ping to check if online
    await openSearchClient.ping();
    
    // Check if index exists
    const exists = await openSearchClient.indices.exists({ index: indexName });
    if (!exists.body) {
      console.log(`OpenSearch index "${indexName}" not found. Creating it...`);
      await openSearchClient.indices.create({
        index: indexName,
        body: {
          mappings: {
            properties: {
              file_id: { type: 'keyword' },
              file_name: { type: 'text', analyzer: 'standard' },
              text_content: { type: 'text', analyzer: 'standard' },
              summary: { type: 'text', analyzer: 'standard' },
              author: { type: 'text' },
              category: { type: 'keyword' },
              keywords: { type: 'text' },
              uploaded_date: { type: 'date' }
            }
          }
        }
      });
      console.log(`OpenSearch index "${indexName}" created successfully.`);
    } else {
      console.log(`OpenSearch index "${indexName}" is ready.`);
    }
  } catch (err) {
    console.warn('OpenSearch connection failed. Falling back to SQL Database for text search.');
    isOpenSearchFallback = true;
  }

  // Always create the db table `extracted_text` to store the raw text locally as a source of truth
  const db = getDb();
  if (!(await db.schema.hasTable('extracted_text'))) {
    await db.schema.createTable('extracted_text', (table) => {
      table.string('file_id').primary().references('file_id').inTable('files').onDelete('CASCADE');
      table.text('text_content').notNullable();
    });
    console.log('Created "extracted_text" table for text backups.');
  }
}

async function indexDocument(fileId, docData) {
  // Always save to database `extracted_text` as local source of truth
  const db = getDb();
  
  const existing = await db('extracted_text').where({ file_id: fileId }).first();
  if (existing) {
    await db('extracted_text').where({ file_id: fileId }).update({
      text_content: docData.text_content
    });
  } else {
    await db('extracted_text').insert({
      file_id: fileId,
      text_content: docData.text_content
    });
  }

  if (!isOpenSearchFallback) {
    const indexName = process.env.OPENSEARCH_INDEX || 'documents';
    try {
      await openSearchClient.index({
        id: fileId,
        index: indexName,
        body: {
          file_id: fileId,
          file_name: docData.file_name,
          text_content: docData.text_content,
          summary: docData.summary,
          author: docData.author,
          category: docData.category,
          keywords: docData.keywords,
          uploaded_date: docData.uploaded_date
        },
        refresh: true
      });
    } catch (err) {
      console.error('Failed to index to OpenSearch, logging error:', err.message);
    }
  }
}

async function searchDocuments(queryStr, filters = {}) {
  const db = getDb();

  if (!isOpenSearchFallback) {
    const indexName = process.env.OPENSEARCH_INDEX || 'documents';
    const mustQueries = [];

    if (queryStr && queryStr.trim() !== '') {
      mustQueries.push({
        multi_match: {
          query: queryStr,
          fields: ['file_name^2', 'text_content', 'summary', 'keywords^1.5', 'author']
        }
      });
    } else {
      mustQueries.push({ match_all: {} });
    }

    if (filters.category) {
      mustQueries.push({ term: { category: filters.category } });
    }
    if (filters.file_type) {
      mustQueries.push({ term: { file_type: filters.file_type } });
    }

    try {
      const response = await openSearchClient.search({
        index: indexName,
        body: {
          query: {
            bool: {
              must: mustQueries
            }
          }
        }
      });

      const hits = response.body.hits.hits;
      const fileIds = hits.map(hit => hit._source.file_id);
      
      if (fileIds.length === 0) return [];

      // Fetch matching file and metadata from database
      const files = await db('files')
        .leftJoin('metadata', 'files.file_id', 'metadata.file_id')
        .whereIn('files.file_id', fileIds);

      // Return ordered by score
      const filesMap = files.reduce((acc, f) => {
        acc[f.file_id] = f;
        return acc;
      }, {});

      return fileIds
        .map(id => filesMap[id])
        .filter(f => !!f)
        .map(f => ({
          ...f,
          score: 1.0 // Or extract the hit score
        }));

    } catch (err) {
      console.warn('OpenSearch query failed, falling back to SQL search:', err.message);
    }
  }

  // Fallback DB Search
  let query = db('files')
    .leftJoin('metadata', 'files.file_id', 'metadata.file_id')
    .leftJoin('extracted_text', 'files.file_id', 'extracted_text.file_id')
    .select('files.*', 'metadata.*');

  if (filters.category) {
    query = query.where('metadata.category', filters.category);
  }
  if (filters.file_type) {
    query = query.where('files.file_type', filters.file_type);
  }

  if (queryStr && queryStr.trim() !== '') {
    const formattedQuery = `%${queryStr.trim().toLowerCase()}%`;
    query = query.where((qb) => {
      qb.whereRaw('LOWER(files.file_name) LIKE ?', [formattedQuery])
        .orWhereRaw('LOWER(extracted_text.text_content) LIKE ?', [formattedQuery])
        .orWhereRaw('LOWER(metadata.summary) LIKE ?', [formattedQuery])
        .orWhereRaw('LOWER(metadata.keyword) LIKE ?', [formattedQuery])
        .orWhereRaw('LOWER(metadata.author) LIKE ?', [formattedQuery]);
    });
  }

  const results = await query.orderBy('files.uploaded_date', 'desc').limit(50);
  return results.map(r => ({ ...r, score: 0.5 }));
}

async function deleteDocument(fileId) {
  const db = getDb();
  await db('extracted_text').where({ file_id: fileId }).delete();

  if (!isOpenSearchFallback) {
    const indexName = process.env.OPENSEARCH_INDEX || 'documents';
    try {
      await openSearchClient.delete({
        id: fileId,
        index: indexName,
        refresh: true
      });
    } catch (err) {
      console.error('Failed to delete from OpenSearch:', err.message);
    }
  }
}

module.exports = {
  initSearch,
  indexDocument,
  searchDocuments,
  deleteDocument,
  getIsOpenSearchFallback: () => isOpenSearchFallback
};
