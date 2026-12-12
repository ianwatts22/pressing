const fs = require('node:fs')
const read = (name) => fs.readFileSync('src/' + name, 'utf8')
const js = ['matcher', 'import', 'sample', 'ui'].map((name) => read(name + '.js')).join('\n')
fs.writeFileSync(
  'Pressing.html',
  read('index.html')
    .replace('/*CSS*/', () => read('style.css'))
    .replace('/*JS*/', () => js),
)
const data = require('./src/sample')()
for (const key of ['source', 'destination'])
  fs.writeFileSync('examples/' + key + '.json', JSON.stringify(data[key], null, 2) + '\n')

fs.copyFileSync('Pressing.html', 'docs/index.html')
