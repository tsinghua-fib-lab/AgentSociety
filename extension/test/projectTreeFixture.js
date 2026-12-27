const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Each fixture shares one VS Code host and one ProjectItem class across the tree modules.
function loadProjectTree(mocks) {
  const cache = new Map();
  function load(name) {
    if (cache.has(name)) return cache.get(name);
    const exports = {};
    cache.set(name, exports);
    const filename = require.resolve('../out/' + name);
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      exports, process, clearTimeout, setTimeout,
      require(id) {
        if (!id.startsWith('.')) return mocks[id] ?? require(id);
        const target = path.posix.join(path.posix.dirname(name), id);
        if (target.startsWith('projectTree/')) return load(target);
        return mocks['./' + target] ?? require('../out/' + target);
      },
    }, { filename });
    return exports;
  }
  return load('projectStructureProvider');
}

module.exports = { loadProjectTree };
