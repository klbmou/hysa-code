import { Project } from 'ts-morph';
import fs from 'fs';

const project = new Project();
const apiFile = project.addSourceFileAtPath('src/web/api.ts');

const filesController = project.createSourceFile('src/web/controllers/files.controller.ts', '', { overwrite: true });
const systemController = project.createSourceFile('src/web/controllers/system.controller.ts', '', { overwrite: true });

const imports = apiFile.getImportDeclarations().map(imp => {
    let spec = imp.getModuleSpecifierValue();
    if (spec.startsWith('../') || spec.startsWith('./')) spec = '../' + spec;
    return { ...imp.getStructure(), moduleSpecifier: spec };
});
filesController.addImportDeclarations(imports);
systemController.addImportDeclarations(imports);

// Export shared variables/helpers from api.ts
function exportVar(name) {
    const decl = apiFile.getVariableDeclaration(name);
    if (decl) decl.getVariableStatement().setIsExported(true);
}
function exportFunc(name) {
    const func = apiFile.getFunction(name);
    if (func) func.setIsExported(true);
}

exportVar('workingDir');
exportVar('LOG');
exportFunc('supportsVision');
exportFunc('toHealthSummary'); // wait, toHealthSummary is imported from model-health
exportFunc('getLastError');
exportFunc('getAllHealth');

// Import them in controllers
filesController.addImportDeclaration({ namedImports: ['workingDir', 'LOG', 'supportsVision'], moduleSpecifier: '../api.js' });
systemController.addImportDeclaration({ namedImports: ['workingDir', 'LOG', 'supportsVision'], moduleSpecifier: '../api.js' });

function move(funcs, target) {
    for (const f of funcs) {
        const fn = apiFile.getFunction(f);
        if (fn) {
            target.addFunction(fn.getStructure());
            fn.remove();
        }
    }
}

move(['getProjectTree', 'getFileContent', 'saveFile', 'getFilePreview', 'runCommand'], filesController);
move(['getStatus', 'getConfig', 'updateConfig', 'getYoloStatus', 'setYoloStatus', 'getFallbackStatus'], systemController);

apiFile.saveSync();
filesController.saveSync();
systemController.saveSync();
console.log("Phase 1 controllers extracted.");
