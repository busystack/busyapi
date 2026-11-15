import 'dart:convert';
import 'dart:io';

import 'package:busyapi_core/busyapi_core.dart';
import 'package:test/test.dart';

import 'test_support.dart';

void main() {
  // Semantic revisions are admitted once with the actual helper cohort. These
  // cases retain the independent readiness shape/capture/launch obligations.
  for (final mutation in ['protocol', 'cohort', 'snapshot', 'host', 'port',
    'generation-missing', 'method-missing', 'tunnel-missing', 'script-changed']) {
    test('native mock readiness rejects $mutation before returning a running session', () async {
      final temp = await Directory.systemTemp.createTemp('busyapi-mock-readiness-');
      addTearDown(() => temp.delete(recursive: true));
      const original = 'openapi: 3.0.4\ninfo: {title: Readiness, version: "1"}\npaths: {/data: {post: {responses: {204: {description: Empty}}}}}\n';
      final file = File('${temp.path}/api.yaml');
      await file.writeAsString(original);
      final main = File('${temp.path}/engine.cjs');
      await File(runtimeHelper).copy(main.path);
      final helper = File('${temp.path}/mock-server.cjs');
      await helper.writeAsString('''
const protocol=${EngineProcess.protocol};
let input='';process.stdin.on('data',data=>input+=data);process.stdin.on('end',()=>{
 const owned=JSON.parse(input),mutation=${jsonEncode(mutation)};
 const identity={name:'controlled-fixture',version:'observed',configuration:'fixture-readiness'};
 const ready={protocol:mutation==='protocol'?1:protocol,cohortIdentity:mutation==='cohort'?'0'.repeat(64):owned.runtimeIdentity,
  event:'ready',snapshot:mutation==='snapshot'?'0'.repeat(64):owned.snapshot,
  tool:'Prism',toolVersion:'5.15.11',host:mutation==='host'?'127.0.0.2':'127.0.0.1',port:mutation==='port'?'invalid':1,operations:1,
  nativeValidation:identity,nativeResponseValidation:identity,nativeParameterValidation:identity,nativeSecurityValidation:identity,
  ...(mutation==='generation-missing'?{}:{nativeGeneration:identity}),...(mutation==='method-missing'?{}:{nativeOperationRouting:identity}),
  ...(mutation==='tunnel-missing'?{}:{nativeTunnels:identity}),upstreamForwarding:false};
 process.stdout.write(JSON.stringify(ready)+'\\n');setInterval(()=>{},1000);
});
''');
      await writeEngineFixtureInventory(main);
      final engine = EngineProcess(executable: runtimeNode, helper: main.path);
      addTearDown(engine.close);
      final project = await BusyProject.open(file.path, engine);
      addTearDown(project.close);
      final plan = await project.prepareMock(file.uri.toString());
      addTearDown(plan.close);
      if (mutation == 'script-changed') await helper.writeAsString('// Changed after admission.\n', mode: FileMode.append);
      await expectLater(plan.start(nodeExecutable: runtimeNode, helper: helper.path),
        throwsA(isA<CoreFailure>().having((error) => error.code, 'code',
          mutation == 'script-changed' ? 'engine.assets.cohort' : 'mock.readiness')));
      expect(await file.readAsString(), original);
    });
  }
}
