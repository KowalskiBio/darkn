#!/bin/bash
# darkn end-to-end smoke test: exercises every Phase-1 R method through the
# stdio protocol, exactly the way the Rust bridge will. Run from repo root:
#   ./scripts/e2e.sh
set -u
cd "$(dirname "$0")/.."

pass=0; fail=0
run() {
  local method="$1"; shift
  local params="$1"
  local resp
  resp=$(printf '{"id":1,"method":"%s","params":%s}\n' "$method" "$params" | Rscript r/darkn.R 2>>/tmp/darkn-e2e-stderr.log)
  if echo "$resp" | grep -q '"ok":true'; then
    echo "PASS  $method"
    pass=$((pass+1))
  else
    echo "FAIL  $method  ->  $resp"
    fail=$((fail+1))
  fi
}

# Negative protocol check: the request must fail and name the rejected token.
reject() {
  local method="$1"; shift
  local params="$1"; shift
  local expected="$1"; shift
  local label="$1"
  local resp
  resp=$(printf '{"id":1,"method":"%s","params":%s}\n' "$method" "$params" | Rscript r/darkn.R 2>>/tmp/darkn-e2e-stderr.log)
  if echo "$resp" | grep -q '"ok":false' && \
     echo "$resp" | grep -Fq "$expected"; then
    echo "PASS  $label"
    pass=$((pass+1))
  else
    echo "FAIL  $label  ->  $resp"
    fail=$((fail+1))
  fi
}

run ping '{}'
run describe '{"values":[12.3,14.5,13.1,15.9,11.8,14.2,13.7,15.1,12.9,14.8],"ciWidth":95}'
run normality '{"values":[12.3,14.5,13.1,15.9,11.8,14.2,13.7,15.1,12.9,14.8]}'
run ttestOne '{"values":[12.3,14.5,13.1,15.9,11.8,14.2,13.7,15.1,12.9,14.8],"mu":10,"tails":2,"ciWidth":95}'
run ttestUnpaired '{"a":[12.3,14.5,13.1,15.9,11.8,14.2,13.7,15.1,12.9,14.8],"b":[10.1,11.8,9.7,12.4,10.9,11.2,10.3,9.9,11.5,12.1],"welch":true,"tails":2,"ciWidth":95}'
run wilcoxonRankSum '{"a":[12.3,14.5,13.1,15.9,11.8],"b":[10.1,11.8,9.7,12.4,10.9],"tails":2}'
run ttestPaired '{"a":[12.3,14.5,13.1,15.9,11.8],"b":[10.1,11.8,9.7,12.4,10.9],"tails":2,"ciWidth":95}'
run wilcoxonSigned '{"a":[12.3,14.5,13.1,15.9,11.8],"b":[10.1,11.8,9.7,12.4,10.9],"tails":2}'
run anovaOne '{"groups":[{"name":"Dose1","values":[4.9,5.2,6.1]},{"name":"Dose2","values":[8.7,9.1,8.9]},{"name":"Dose3","values":[14.2,13.8,14.6]}],"ciWidth":95}'
run anovaTwo '{"values":[10,12,14,16,11,13,15,17],"factorA":["a1","a1","a2","a2","a1","a1","a2","a2"],"factorB":["b1","b2","b1","b2","b1","b2","b1","b2"]}'
run linreg '{"x":[1,2,3,4,5,6,7,8],"y":[2.1,4.0,6.2,7.9,10.1,11.8,14.2,15.9],"ciWidth":95}'
run nlreg '{"x":[0,0.1,0.3,1,3,10,100,1000],"y":[4.9,5.2,6.1,8.7,14.2,19.6,23.1,23.5],"model":"fourPL","ciWidth":95}'
run correlate '{"x":[1,2,3,4,5,6,7,8],"y":[2.1,4.0,6.2,7.9,10.1,11.8,14.2,15.9],"method":"pearson","ciWidth":95}'
# Results-sheet chaining roles for correlate are a/b.
run correlate '{"a":[1,2,3,4,5,6,7,8],"b":[2.1,4.0,6.2,7.9,10.1,11.8,14.2,15.9],"method":"pearson","ciWidth":95}'
run contingency '{"matrix":[[23,7],[11,19]],"expected":false}'
run gofChisq '{"observed":[10,20,30],"expected":[0.25,0.25,0.5],"expectedType":"auto"}'
run gofChisq '{"observed":[10,20,30],"expected":[1,1,2],"expectedType":"counts"}'
run survival '{"time":[6,9,13,18,22,28,33,41,5,8,10,15,19,24,29],"status":[1,1,0,1,1,0,1,1,1,1,1,1,0,1,1],"groups":["DrugA","DrugA","DrugA","DrugA","DrugA","DrugA","DrugA","DrugA","Vehicle","Vehicle","Vehicle","Vehicle","Vehicle","Vehicle","Vehicle"]}'

# Phase-2 methods
run anovaRepeated '{"groups":[{"name":"T1","values":[5.1,4.8,5.5,4.9,5.2,5]},{"name":"T2","values":[6,5.9,6.4,6.1,6.3,6.2]},{"name":"T3","values":[7.2,7,7.5,7.1,7.4,7.3]}],"subjectIds":["S1","S2","S3","S4","S5","S6"]}'
run friedman '{"groups":[{"name":"T1","values":[5.1,4.8,5.5,4.9,5.2,5]},{"name":"T2","values":[6,5.9,6.4,6.1,6.3,6.2]},{"name":"T3","values":[7.2,7,7.5,7.1,7.4,7.3]}],"subjectIds":["S1","S2","S3","S4","S5","S6"]}'
run kruskalWallis '{"groups":[{"name":"A","values":[2.1,2.4,2,2.8,2.3,2.5]},{"name":"B","values":[3.1,3.5,3,3.8,3.4]},{"name":"C","values":[4.2,4,4.8,4.5,4.7,4.1,4.4]}],"pAdj":"holm"}'
run ancova '{"x":[1,2,3,4,5,6,7,8,1.2,2.2,3.2,4.2,5.2,6.2,7.2,8.2,0.9,1.9,2.9,3.9,4.9,5.9,6.9,7.9],"y":[1.96358755896625,2.91063774760647,2.99337876116725,3.75493866028168,5.47139566241265,5.32633947213065,6.92944225848481,7.34996711597789,3.52171081771756,3.83835176973109,4.60862670533442,5.50065930993081,5.72468264116518,6.93777390181402,7.28002198691698,8.44493078707179,4.44081218370095,5.58510865916452,5.6931378880493,6.36771275256765,7.05699295111399,8.02365672290869,8.55295808585798,9.57102299977953],"groups":["A","A","A","A","A","A","A","A","B","B","B","B","B","B","B","B","C","C","C","C","C","C","C","C"],"ciWidth":95}'
run mixedModel '{"y":[-1.52671089717143,-0.619929384521726,-0.709210112470648,0.875295317368948,0.386568712817299,1.25671764465029,-1.85906692855222,-0.606679668822395,0.847096203683943,1.43484519553514,-0.253093127408028,0.664998366783189,0.000637188103728745,0.369263857919647,1.09770470068282,2.06939592489752,-0.882321009072917,0.143404663773532,1.48480322946459,2.0524513174582],"group":["ctrl","trt","ctrl","trt","ctrl","trt","ctrl","trt","ctrl","trt","ctrl","trt","ctrl","trt","ctrl","trt","ctrl","trt","ctrl","trt"],"subject":["S1","S1","S2","S2","S3","S3","S4","S4","S5","S5","S6","S6","S7","S7","S8","S8","S9","S9","S10","S10"]}'
run logistic '{"x":[1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10],"y":[0,0,0,1,0,0,0,1,0,1,1,0,1,1,1,0,1,1,1,1]}'
run cox '{"time":[9,13,13,18,23,28,31,34,45,48,161,31,36,39,41,47,50,55,58,60,106,115,134],"status":[1,1,0,1,1,0,1,1,0,1,0,1,1,1,1,1,1,1,1,1,1,1,1],"groups":["Maintained","Maintained","Maintained","Maintained","Maintained","Maintained","Maintained","Maintained","Maintained","Maintained","Maintained","Nonmaintained","Nonmaintained","Nonmaintained","Nonmaintained","Nonmaintained","Nonmaintained","Nonmaintained","Nonmaintained","Nonmaintained","Nonmaintained","Nonmaintained","Nonmaintained"]}'
run ttestMatrix '{"columns":[{"name":"A","values":[5.1,4.9,5.4,5,5.2,6.1]},{"name":"B","values":[4.2,4.5,4,4.8,4.3,4.6]},{"name":"C","values":[6.2,6.5,6,6.8,6.3,6.6]}],"welch":true,"ciWidth":95,"pAdj":"holm"}'
run corrmatrix '{"columns":[{"name":"A","values":[1,2,3,4,5,null]},{"name":"B","values":[2,1,4,3,6,7]},{"name":"C","values":[1,0,1,0,1,1]}],"method":"pearson"}'
run partialCorr '{"x":[0.10175601069368,0.0378086514154237,0.130084039720128,-0.291067822953778,null,-1.46800206934604,2.65660528602875,-2.25378847567793,-0.621109084610265,-0.824675340319656,0.545997729384168,2.04637564501036,0.0360016515677507,-0.902292441342405,0.288085510376097,-0.279393264754421,-0.0531291453237779,1.7046003543992,1.32123905309274,-0.435372929162776,2.33130757642404,-1.23726797299407,-0.491080289935904,0.691058401015882,0.547804362477651,0.276468055367379,-0.898211220533309,2.24479549264645,-2.01660114009476,0.370726073060437],"y":[-0.0748121191758724,0.323720229178597,-0.31761921348077,0.0730931391365297,0.197324332817667,-0.132077797133372,1.74777168704966,-1.55367716955415,-1.26907776096751,-1.02511069630232,0.207114549048133,null,0.611411279898938,-0.00342663839868579,-0.652148636290145,0.069794006621568,-0.812079198299956,1.87914489318215,-0.418942566479914,-0.481408177145155,1.49151244006635,-1.605690424114,-0.0607366678179996,-0.260070752143272,0.349544962302455,0.29241882962725,0.730170268943861,2.23382284034341,-1.19515367065193,0.363302773803572],"z":[-1.18945374525972,0.388581229632553,-0.344333349210725,-0.547896138418295,0.980662215750191,-0.236646007272852,0.809739704347715,-0.744779528664041,-0.259787013127099,-0.183083830410215,0.518629987612905,0.883465100720314,0.589829072632608,-0.196704650843791,0.659593777928567,-0.260584627446975,-0.572505509650733,1.4065584069618,0.504270507826227,-0.700280925685351,1.42342347886737,-1.04265811985749,0.00116919469366972,1.0904551661121,-0.998715247417811,0.534829992287411,-0.123767951685906,2.1193033079271,-1.51347587392399,0.255194870622439]}'
run grubbs '{"values":[199.31,199.53,200.19,200.82,201.93,201.95,202.18,245.57]}'
run routOutlier '{"x":[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],"y":[5.59676675771733,5.54824146288313,7.79050272906987,9.50629008396883,10.8234146585128,11.9151003871268,14.7092175979512,14.9242727692695,18.1147389711016,17.9498287207581,20.5438957233788,22.8293163141609,21.3889114391101,23.7769689865461,43.3933429308851,27.5087603184561,28.2725976628671,27.8748356632762,29.5476264571396,34.0560906765842,34.2546891247372,34.574953252816,37.3624661153923,39.9717397593381,42.016154769012,41.655624694715,43.2941844937849,43.5894695318442,46.868077883865,47.4880040992319],"q":0.01}'
run fisherRxC '{"matrix":[[8,3],[2,7]]}'
run mcnemar '{"matrix":[[40,12],[5,30]]}'
# Nonlinear regression: quadratic
run nlreg '{"x":[-3,-2,-1,0,1,2,3],"y":[-0.4,-1.1,-0.3,0.85,3.55,7.1,11.45],"model":"quadratic","ciWidth":95}'
# Nonlinear regression: Gaussian
run nlreg '{"x":[-5,-4.58333333333333,-4.16666666666667,-3.75,-3.33333333333333,-2.91666666666667,-2.5,-2.08333333333333,-1.66666666666667,-1.25,-0.833333333333333,-0.416666666666666,0,0.416666666666667,0.833333333333334,1.25,1.66666666666667,2.08333333333333,2.5,2.91666666666667,3.33333333333333,3.75,4.16666666666667,4.58333333333333,5],"y":[0.0301657587027647,-0.0193087795247373,0.0126010125187396,0.0488318947277319,-0.00293855902369032,0.0948227293248677,0.17668170848941,0.450296313602758,0.833876355979755,1.57538074816852,2.60958745106386,3.83568772708956,5.21725143496352,6.31959498251725,6.9627078019061,6.85175151374921,6.16750133030282,4.93653794500401,3.61746588112336,2.34090012783532,1.40811901013761,0.737130144264769,0.380274870375662,0.136767948542395,0.0715554021577941],"model":"gaussian","ciWidth":95}'
# Nonlinear regression: two-phase decay
run nlreg '{"x":[0,0.333333333333333,0.666666666666667,1,1.33333333333333,1.66666666666667,2,2.33333333333333,2.66666666666667,3,3.33333333333333,3.66666666666667,4,4.33333333333333,4.66666666666667,5,5.33333333333333,5.66666666666667,6,6.33333333333333,6.66666666666667,7,7.33333333333333,7.66666666666667,8,8.33333333333333,8.66666666666667,9,9.33333333333333,9.66666666666667,10],"y":[9.01,6.26159784927084,4.78917794981258,3.88913107822822,3.37837739422093,2.98296194587416,2.74801310272575,2.55677372413171,2.36212664232082,2.24710274010513,2.09000149252103,2.01188021099358,1.89025994887612,1.83845654038184,1.73023302676812,1.6846174800941,1.58580609948968,1.55811040861598,1.48092738572653,1.46872163038693,1.3960139476938,1.38237344240254,1.3124116096924,1.31077762711136,1.25715442254411,1.26625528475912,1.21282088296275,1.21661661436915,1.16243022697232,1.17506968024212,1.13436121540936],"model":"twoPhaseDecay","ciWidth":95}'
# Nonlinear regression: two-site binding
run nlreg '{"x":[0.01,0.03,0.1,0.3,1,3,10,30],"y":[0.211498728247816,0.628576839174736,2.02914001421464,5.58684943242664,14.5238095238095,27.2608695652174,41.6666666666667,52.5],"model":"twoSiteBinding","ciWidth":95}'
# Nonlinear regression: allosteric sigmoid (Hill)
run nlreg '{"x":[0,0.1,0.3,1,3,10,30,100],"y":[0,0.0176714217385914,0.0916874247994279,0.552836098887308,2.74525273764512,13.0601937481871,32.3764777455288,45.8950242389117],"model":"allostericSigmoid","ciWidth":95}'
# Nonlinear regression: custom equations (validated AST, no raw eval)
run customFit '{"x":[0,0.1,0.2,0.5,1,2,5,10,20],"y":[0,1.8,3.3,8,17,31,55,70,83],"equation":"Vmax * x / (Km + x)","starts":{"Vmax":100,"Km":5},"ciWidth":95}'
run customFit '{"x":[1,2,3,4,5,6,7,8],"y":[2.1,4.0,6.2,7.9,10.1,11.8,14.2,15.9],"equation":"intercept + slope * x","starts":{"intercept":0,"slope":1},"ciWidth":95}'
reject customFit '{"x":[1,2,3,4],"y":[1,2,3,4],"equation":"system(\"x\")"}' 'system' 'customFit rejects unknown call'
reject customFit '{"x":[1,2,3,4],"y":[1,2,3,4],"equation":"x ~ y"}' '~' 'customFit rejects formula'
reject customFit '{"x":[1,2,3,4],"y":[1,2,3,4],"equation":"a + exp"}' 'exp' 'customFit rejects bare function name'
# Exact/nonparametric and p-value-adjustment variants
run ttestOne '{"values":[5.1,4.9,5.4,5,5.2,5.3],"mu":5,"exact":true}'
run ttestUnpaired '{"a":[5.1,4.9,5.4,5,5.2,6.1],"b":[4.2,4.5,4,4.8,4.3],"exact":true}'
run ttestPaired '{"a":[5.1,4.9,5.4,5,5.2],"b":[4.8,4.7,5.1,5.2,5],"exact":true}'
run wilcoxonRankSum '{"a":[1,2,4,5,8],"b":[3,4,6,9],"exact":true}'
run wilcoxonSigned '{"a":[5.1,4.9,5.4,5,5.2,6],"b":[4.8,4.7,5.1,5.2,5,5.9],"exact":true}'
run anovaOne '{"groups":[{"name":"Control","values":[5.1,4.9,5.4,5]},{"name":"DrugA","values":[6.1,6.4,5.9,6.2]},{"name":"DrugB","values":[7.1,7.4,6.9,7.2]}],"pAdj":"bh","ciWidth":95}'
run anovaTwo '{"values":[1,2,2,3,2,3,3,4,5,6,6,7,6,7,7,8],"factorA":["low","low","low","low","low","low","low","low","high","high","high","high","high","high","high","high"],"factorB":["ctrl","ctrl","ctrl","ctrl","trt","trt","trt","trt","ctrl","ctrl","ctrl","ctrl","trt","trt","trt","trt"],"replication":"auto","pAdj":"holm"}'
run mcnemar '{"matrix":[[40,12],[5,30]],"exact":true}'
# Agreement, ROC and principal components
run blandAltman '{"a":[5.1,4.9,5.4,5,5.2,5.3,5.6,4.8],"b":[4.8,5,5.1,5.2,5,5.4,5.3,4.9],"ciWidth":95}'
run deming '{"a":[1,2,3,4,5,6,7,8],"b":[2.1,4.0,6.2,7.9,10.1,11.8,14.2,15.9],"errorRatio":1,"ciWidth":95}'
run deming '{"a":[1,2,3,4,5,6,7,8],"b":[2.1,4.0,6.2,7.9,10.1,11.8,14.2,15.9],"errorRatio":2,"ciWidth":95}'
run passingBablok '{"a":[1,2,3,4,5,6,7,8],"b":[2.1,4.0,6.2,7.9,10.1,11.8,14.2,15.9],"ciWidth":95}'
run roc '{"values":[1,2,3,4,5,6,7,8,9,10],"status":[0,0,0,0,0,1,1,1,1,1],"ciWidth":95}'
run pca '{"columns":[{"name":"A","values":[2.5,0.5,2.2,1.9,3.1,2.3,2,1,1.5,1.1]},{"name":"B","values":[2.4,0.7,2.9,2.2,3,2.7,1.6,1.1,1.6,0.9]},{"name":"C","values":[1,0.2,0.8,0.5,1.2,0.9,0.7,0.3,0.4,0.2]}],"scale":"unit"}'

# Additional comparison, assumption, smoothing and runs methods
run anovaWelch '{"groups":[{"name":"Dose1","values":[4.9,5.2,6.1]},{"name":"Dose2","values":[8.7,9.1,8.9]},{"name":"Dose3","values":[14.2,13.8,14.6]}]}'
run levene '{"values":[1.1,1.4,0.9,1.2,2.2,2.5,2.0,2.9,3.1,3.4,2.8,3.6],"groups":["Low","Low","Low","Low","Mid","Mid","Mid","Mid","High","High","High","High"],"center":"median"}'
run wilcoxonOne '{"values":[1.2,2.5,2,4.1,3.3,5,8],"mu":2,"tails":2}'
run signTest '{"a":[1.2,2.3,2.3,4.5,5.1],"b":[1,2,2.3,4,5.5]}'
run signTest '{"a":[1,2,3,4,5],"mu":3}'
run smoothing '{"x":[4,1,3,2,5],"y":[40,10,30,20,55],"method":"lowess","frac":0.5,"points":9}'
run smoothing '{"x":[4,1,3,2,5],"y":[40,10,30,20,55],"method":"spline","points":9}'
run runsTest '{"values":[1,1,1,1,1,0,0,0,0,0]}'

# Weighted and polynomial linear regression, ANOVA diagnostics/post-hoc,
# and the extended p.adjust family.
run linreg '{"x":[1,2,3,4,5,6,7,8],"y":[2.1,4.0,6.2,7.9,10.1,11.8,14.2,15.9],"weights":[1,1,2,2,3,3,4,4],"ciWidth":95}'
run linreg '{"x":[1,2,3,4,5,6,7,8],"y":[2.1,4.0,6.2,7.9,10.1,11.8,14.2,15.9],"degree":2,"ciWidth":95}'
run linreg '{"x":[1,2,3,4,5,6,7,8],"y":[2.1,4.0,6.2,7.9,10.1,11.8,14.2,15.9],"degree":3,"ciWidth":95}'
run linreg '{"x":[1,2,3,4,5,6,7,8],"y":[2.1,4.0,6.2,7.9,10.1,11.8,14.2,15.9],"degree":4,"ciWidth":95}'
run anovaOne '{"groups":[{"name":"Control","values":[5.1,4.9,5.4,5]},{"name":"DrugA","values":[6.1,6.4,5.9,6.2]},{"name":"DrugB","values":[7.1,7.4,6.9,7.2]}],"posthoc":"tukey","ciWidth":95}'
run anovaOne '{"groups":[{"name":"Control","values":[5.1,4.9,5.4,5]},{"name":"DrugA","values":[6.1,6.4,5.9,6.2]},{"name":"DrugB","values":[7.1,7.4,6.9,7.2]}],"posthoc":"dunnett","ciWidth":95}'
run anovaOne '{"groups":[{"name":"Control","values":[5.1,4.9,5.4,5]},{"name":"DrugA","values":[6.1,6.4,5.9,6.2]},{"name":"DrugB","values":[7.1,7.4,6.9,7.2]}],"posthoc":"none","ciWidth":95}'
run anovaOne '{"groups":[{"name":"Control","values":[5.1,4.9,5.4,5]},{"name":"DrugA","values":[6.1,6.4,5.9,6.2]},{"name":"DrugB","values":[7.1,7.4,6.9,7.2]}],"pAdj":"by","ciWidth":95}'
run anovaOne '{"groups":[{"name":"Control","values":[5.1,4.9,5.4,5]},{"name":"DrugA","values":[6.1,6.4,5.9,6.2]},{"name":"DrugB","values":[7.1,7.4,6.9,7.2]}],"pAdj":"hochberg","ciWidth":95}'
run anovaTwo '{"values":[1,2,2,3,2,3,3,4,5,6,6,7,6,7,7,8],"factorA":["low","low","low","low","low","low","low","low","high","high","high","high","high","high","high","high"],"factorB":["ctrl","ctrl","ctrl","ctrl","trt","trt","trt","trt","ctrl","ctrl","ctrl","ctrl","trt","trt","trt","trt"],"replication":"auto","pAdj":"by"}'
run anovaTwo '{"values":[1,2,2,3,2,3,3,4,5,6,6,7,6,7,7,8],"factorA":["low","low","low","low","low","low","low","low","high","high","high","high","high","high","high","high"],"factorB":["ctrl","ctrl","ctrl","ctrl","trt","trt","trt","trt","ctrl","ctrl","ctrl","ctrl","trt","trt","trt","trt"],"replication":"auto","pAdj":"hochberg"}'
run kruskalWallis '{"groups":[{"name":"A","values":[2.1,2.4,2,2.8,2.3,2.5]},{"name":"B","values":[3.1,3.5,3,3.8,3.4]},{"name":"C","values":[4.2,4,4.8,4.5,4.7,4.1,4.4]}],"pAdj":"by"}'
run kruskalWallis '{"groups":[{"name":"A","values":[2.1,2.4,2,2.8,2.3,2.5]},{"name":"B","values":[3.1,3.5,3,3.8,3.4]},{"name":"C","values":[4.2,4,4.8,4.5,4.7,4.1,4.4]}],"pAdj":"hochberg"}'
run ttestMatrix '{"columns":[{"name":"A","values":[5.1,4.9,5.4,5,5.2,6.1]},{"name":"B","values":[4.2,4.5,4,4.8,4.3,4.6]},{"name":"C","values":[6.2,6.5,6,6.8,6.3,6.6]}],"welch":true,"ciWidth":95,"pAdj":"by"}'
run ttestMatrix '{"columns":[{"name":"A","values":[5.1,4.9,5.4,5,5.2,6.1]},{"name":"B","values":[4.2,4.5,4,4.8,4.3,4.6]},{"name":"C","values":[6.2,6.5,6,6.8,6.3,6.6]}],"welch":true,"ciWidth":95,"pAdj":"hochberg"}'

# Regression diagnostics + Results-style chaining ----------------------------
# Run linreg through the protocol, verify every diagnostics array against
# base R, then feed its residuals into normality and compare the Shapiro p
# with a direct shapiro.test() on the same residuals.
diag_tmp=$(mktemp -d)
printf '{"id":1,"method":"linreg","params":{"x":[1,2,3,4,5,6,7,8],"y":[2.1,4.0,6.2,7.9,10.1,11.8,14.2,15.9],"ciWidth":95}}\n' \
  | Rscript r/darkn.R > "$diag_tmp/linreg.json" 2>>/tmp/darkn-e2e-stderr.log

if Rscript - "$diag_tmp" <<'RS'
args <- commandArgs(trailingOnly = TRUE)
dir <- args[[1L]]
suppressMessages(library(jsonlite))
resp <- fromJSON(file.path(dir, "linreg.json"), simplifyVector = FALSE)
stopifnot(isTRUE(resp$ok))
d <- resp$result$diagnostics
x <- c(1, 2, 3, 4, 5, 6, 7, 8)
y <- c(2.1, 4.0, 6.2, 7.9, 10.1, 11.8, 14.2, 15.9)
fit <- lm(y ~ x)
stopifnot(
  length(d$fitted) == length(x),
  length(d$residuals) == length(x),
  length(d$stdResids) == length(x),
  length(d$cooksD) == length(x),
  length(d$leverage) == length(x),
  length(d$fittedOrder) == length(x)
)
close <- function(actual, expected, label, tol = 1e-9) {
  a <- as.numeric(unlist(actual))
  e <- as.numeric(expected)
  if (length(a) != length(e) || any(abs(a - e) > tol * pmax(1, abs(e)))) {
    stop(sprintf("%s mismatch", label))
  }
}
close(d$fitted, unname(fitted(fit)), "fitted")
close(d$residuals, unname(residuals(fit)), "residuals")
close(d$stdResids, unname(rstandard(fit)), "stdResids")
close(d$cooksD, unname(cooks.distance(fit)), "cooksD")
close(d$leverage, unname(hatvalues(fit)), "leverage")
stopifnot(identical(as.integer(unlist(d$fittedOrder)),
                    order(unname(fitted(fit)))))
# Build the chained normality request from the linreg residuals array.
req <- list(
  id = 1,
  method = "normality",
  params = list(values = as.numeric(unlist(d$residuals)))
)
writeLines(
  jsonlite::toJSON(req, auto_unbox = TRUE, digits = NA),
  file.path(dir, "normality-request.json")
)
expected <- shapiro.test(as.numeric(unlist(d$residuals)))$p.value
writeLines(format(expected, digits = 17),
           file.path(dir, "expected-p.txt"))
RS
then
  echo "PASS  linreg diagnostics"
  pass=$((pass+1))
else
  echo "FAIL  linreg diagnostics"
  fail=$((fail+1))
fi

if [ -f "$diag_tmp/normality-request.json" ]; then
  Rscript r/darkn.R < "$diag_tmp/normality-request.json" \
    > "$diag_tmp/normality.json" 2>>/tmp/darkn-e2e-stderr.log
  if Rscript - "$diag_tmp" <<'RS'
args <- commandArgs(trailingOnly = TRUE)
dir <- args[[1L]]
suppressMessages(library(jsonlite))
resp <- fromJSON(file.path(dir, "normality.json"), simplifyVector = FALSE)
stopifnot(isTRUE(resp$ok))
expected <- as.numeric(readLines(file.path(dir, "expected-p.txt"), warn = FALSE))
actual <- as.numeric(resp$result$p)
if (length(actual) != 1L ||
    abs(actual - expected) > 1e-12 * max(1, abs(expected))) {
  stop(sprintf("chained normality p mismatch: %.17g != %.17g",
               actual, expected))
}
cat(sprintf("      Shapiro p = %.6g (direct R reference)\n", actual))
RS
  then
    echo "PASS  normality chain on linreg residuals"
    pass=$((pass+1))
  else
    echo "FAIL  normality chain on linreg residuals"
    fail=$((fail+1))
  fi
else
  echo "FAIL  normality chain on linreg residuals (no request produced)"
  fail=$((fail+1))
fi
rm -rf "$diag_tmp"

echo "----"
echo "passed: $pass   failed: $fail"
[ "$fail" -eq 0 ]
