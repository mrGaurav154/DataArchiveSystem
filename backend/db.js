const knex = require('knex');
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
require('dotenv').config({ path: path.join(__dirname, '../.env') });

let db;
let isSQLite = false;

// Attempt PostgreSQL connection
async function initDb() {
  const pgConfig = {
    client: 'pg',
    connection: {
      host: process.env.DB_HOST || 'localhost',
      port: process.env.DB_PORT || 5432,
      user: process.env.DB_USER || 'postgres',
      password: process.env.DB_PASSWORD || 'postgres',
      database: process.env.DB_NAME || 'dataarchive',
    },
    useNullAsDefault: true,
  };

  try {
    console.log('Attempting to connect to PostgreSQL...');
    db = knex(pgConfig);
    // Simple query to verify connection
    await db.raw('SELECT 1');
    console.log('Successfully connected to PostgreSQL database.');
  } catch (err) {
    console.warn('PostgreSQL connection failed. Falling back to local SQLite3.');
    isSQLite = true;
    
    // Setup SQLite config
    const sqlitePath = path.join(__dirname, '../database.sqlite');
    db = knex({
      client: 'sqlite3',
      connection: {
        filename: sqlitePath,
      },
      useNullAsDefault: true,
      pool: {
        afterCreate: (conn, cb) => {
          conn.run('PRAGMA foreign_keys = ON', cb);
        }
      }
    });
    console.log(`SQLite database connected at: ${sqlitePath}`);
  }

  // Create tables if they don't exist
  await createSchemas();
  await seedDefaultAdmin();
}

async function createSchemas() {
  // Users Table
  if (!(await db.schema.hasTable('users'))) {
    await db.schema.createTable('users', (table) => {
      if (isSQLite) {
        table.string('user_id').primary();
      } else {
        table.uuid('user_id').primary().defaultTo(db.raw('gen_random_uuid()'));
      }
      table.string('name').notNullable();
      table.string('email').unique().notNullable();
      table.string('password').notNullable();
      table.string('role').notNullable().defaultTo('Viewer');
      table.timestamp('created_at').defaultTo(db.fn.now());
    });
    console.log('Created "users" table.');
  }

  // Files Table
  if (!(await db.schema.hasTable('files'))) {
    await db.schema.createTable('files', (table) => {
      if (isSQLite) {
        table.string('file_id').primary();
      } else {
        table.uuid('file_id').primary().defaultTo(db.raw('gen_random_uuid()'));
      }
      table.string('file_name').notNullable();
      table.string('file_type').notNullable();
      table.bigInteger('file_size').notNullable();
      table.text('storage_path').notNullable();
      table.string('status').notNullable().defaultTo('pending'); // pending, processing, completed, failed
      table.string('uploaded_by').references('user_id').inTable('users').onDelete('SET NULL');
      table.timestamp('uploaded_date').defaultTo(db.fn.now());
    });
    console.log('Created "files" table.');
  }

  // Metadata Table
  if (!(await db.schema.hasTable('metadata'))) {
    await db.schema.createTable('metadata', (table) => {
      if (isSQLite) {
        table.string('metadata_id').primary();
      } else {
        table.uuid('metadata_id').primary().defaultTo(db.raw('gen_random_uuid()'));
      }
      table.string('file_id').references('file_id').inTable('files').onDelete('CASCADE');
      table.text('summary');
      table.text('keyword'); // Stored as comma separated or stringified json
      table.string('author');
      table.string('category');
      table.timestamp('created_date').defaultTo(db.fn.now());
    });
    console.log('Created "metadata" table.');
  }

  // Logs Table
  if (!(await db.schema.hasTable('logs'))) {
    await db.schema.createTable('logs', (table) => {
      if (isSQLite) {
        table.string('log_id').primary();
      } else {
        table.uuid('log_id').primary().defaultTo(db.raw('gen_random_uuid()'));
      }
      table.string('user_id').references('user_id').inTable('users').onDelete('SET NULL');
      table.string('action').notNullable();
      table.timestamp('timestamp').defaultTo(db.fn.now());
    });
    console.log('Created "logs" table.');
  }
}

async function seedDefaultAdmin() {
  const adminEmail = 'admin@dataarchive.com';
  const existingAdmin = await db('users').where({ email: adminEmail }).first();
  
  if (!existingAdmin) {
    const hashedPassword = await bcrypt.hash('admin123', 10);
    const userId = isSQLite ? 'admin-uuid-00000000-0000-0000-0000-000000000000' : '00000000-0000-0000-0000-000000000000';
    
    await db('users').insert({
      user_id: userId,
      name: 'System Admin',
      email: adminEmail,
      password: hashedPassword,
      role: 'Admin'
    });
    console.log('Created default admin: admin@dataarchive.com / admin123');
  }
}

module.exports = {
  initDb,
  getDb: () => db,
  getIsSQLite: () => isSQLite
};
