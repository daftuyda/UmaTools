'use strict';

const { scripts } = require('../../package.json');

// Run the standalone generators in order in a single Node process. In
// particular, guides supply images, and the API bundle uses the minified data.
const steps = {
  'build:guides': () => require('./generate-guides').generateGuides(),
  'build:site': () => require('./check-styles').checkStyles(),
  'build:skills-core': () => require('./generate-skills-core').generateSkillsCore(),
  'minify:json': () => require('./minify-json').minifyJson(),
  'convert:images': () => require('./convert-images-webp').convertImages(),
  'build:master-core': () => require('./generate-master-core').generateMasterCore(),
  'build:api-assets': () => require('./prepare-api-assets').prepareApiAssets(),
};

async function build() {
  for (const [name, run] of Object.entries(steps)) {
    console.log(`\n> ${name}\n> ${scripts[name]}\n`);
    await run();
  }
}

build().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
