'use strict';
const fs = require('node:fs');
const path = require('node:path');
require('../src/db');
const file = path.join(__dirname, '..', 'data', 'admin-initial-password.txt');
console.log('Database initialized: data/shop.db');
if (fs.existsSync(file)) {
  console.log('Initial administrator credentials are stored in data/admin-initial-password.txt');
  console.log(fs.readFileSync(file, 'utf8').trim());
} else {
  console.log('Administrator account already exists. Use Admin → Admin accounts to manage passwords.');
}
console.log('Change the password after your first sign-in.');
