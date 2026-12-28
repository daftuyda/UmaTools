'use strict';

const fs = require('node:fs');
const path = require('node:path');
const postcss = require('postcss');

function checkStyles() {
  postcss.parse(fs.readFileSync(path.join(__dirname, '../../public/css/air.css'), 'utf8'));
}

if (require.main === module) checkStyles();
module.exports = { checkStyles };
