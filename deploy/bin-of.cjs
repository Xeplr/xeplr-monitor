// The absolute path of a package's command, found from the API the way Node
// finds a package: <dir>/node_modules/<package> from the API's folder upward
// (beside it in a release, the checkout's root locally). Not require.resolve:
// a command-only package (dotenv-cli) has nothing to require.
//   node deploy/bin-of.cjs <apiDir> <package> <command>
var fs = require('fs');
var path = require('path');
var apiDir = path.resolve(process.argv[2]), name = process.argv[3], command = process.argv[4];
for (var dir = apiDir; ; dir = path.dirname(dir)) {
  var pj = path.join(dir, 'node_modules', name, 'package.json');
  if (fs.existsSync(pj)) {
    var p = JSON.parse(fs.readFileSync(pj, 'utf8'));
    var bin = typeof p.bin === 'string' ? p.bin : (p.bin || {})[command];
    if (!bin) { console.error(name + ' has no command ' + command); process.exit(1); }
    console.log(path.join(path.dirname(pj), bin));
    process.exit(0);
  }
  if (path.dirname(dir) === dir) { console.error('cannot find ' + name + ' from ' + apiDir); process.exit(1); }
}
