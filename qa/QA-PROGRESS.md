# darkn QA campaign — master progress ledger

Verdicts: PENDING -> FAIL -> FIXED / GAP-DOCUMENTED / PASS. Updated continuously.

| ID | Suite | Area | Workflow | Verdict | Evidence |
|---|---|---|---|---|---|
| S001 | simple | A. Import & table creation | CSV with semicolon delimiters (European locale) | PASS | findings-simple-A.md |
| S002 | simple | A. Import & table creation | CSV with decimal commas (12,3) — silent-corruption trap | FIXED | findings-simple-A.md |
| S003 | simple | A. Import & table creation | CSV with quoted fields containing commas + embedded newlines | PASS | findings-simple-A.md |
| S004 | simple | A. Import & table creation | CSV with BOM + CRLF line endings | PASS | findings-simple-A.md |
| S005 | simple | A. Import & table creation | CSV with 10,000 rows — grid + analysis performance | PASS | findings-simple-A.md |
| S006 | simple | A. Import & table creation | CSV with a single column only | FIXED | findings-simple-A.md |
| S007 | simple | A. Import & table creation | CSV that is header-only (zero data rows) | FIXED | findings-simple-A.md |
| S008 | simple | A. Import & table creation | Mixed numeric/text column (12, NA, 14) | FIXED | findings-simple-A.md |
| S009 | simple | A. Import & table creation | Missing-value zoo: empty, NA, NaN, - in one column | FIXED | findings-simple-A.md |
| S010 | simple | A. Import & table creation | XLSX multi-sheet workbook -> import sheet 2 only | FIXED | findings-simple-A.md |
| S011 | simple | A. Import & table creation | XLSX with a date column (UTC-shift verification) | FIXED | findings-simple-A.md |
| S012 | simple | A. Import & table creation | XLSX with merged cells | PASS | findings-simple-A.md |
| S013 | simple | A. Import & table creation | XLSX with formulas (must import values, not formulas) | PASS | findings-simple-A.md |
| S014 | simple | A. Import & table creation | XML with replicate subcolumns -> flattened | PASS | findings-simple-A.md |
| S015 | simple | A. Import & table creation | XML with replicate subcolumns -> aggregated mean+/-SD | PASS | findings-simple-A.md |
| S016 | simple | A. Import & table creation | XML with 3 tables -> import only the middle one | PASS | findings-simple-A.md |
| S017 | simple | A. Import & table creation | Clipboard paste: tab-separated spreadsheet block | GAP-DOCUMENTED | findings-simple-A.md |
| S018 | simple | A. Import & table creation | Clipboard paste with trailing newline + interior blank rows | GAP-DOCUMENTED | findings-simple-A.md |
| S019 | simple | A. Import & table creation | Re-import the same file -> duplicate sheet titles | GAP-DOCUMENTED | findings-simple-A.md |
| S020 | simple | A. Import & table creation | Import with duplicate column titles -> downstream role pickers | PASS | findings-simple-A.md |
| S021 | simple | B. Editing & table ops | Type text into a numeric Y column | FIXED | batchB.test.ts — override deletes derivedFrom, keeps value |
| S022 | simple | B. Editing & table ops | Edit source cell -> derived recomputes -> linked results go stale -> refresh | PASS | findings-simple-B.md |
| S023 | simple | B. Editing & table ops | Derived log10 over values containing 0 and negatives | PASS | findings-simple-B.md |
| S024 | simple | B. Editing & table ops | Derived z-score on a constant column | PASS | findings-simple-B.md |
| S025 | simple | B. Editing & table ops | Chained derivation (derive from a derived column) | PASS | findings-simple-B.md |
| S026 | simple | B. Editing & table ops | Remove live link -> edit source -> derived must NOT move | PASS | findings-simple-B.md |
| S027 | simple | B. Editing & table ops | Delete a derived column's source column | PASS | findings-simple-B.md |
| S028 | simple | B. Editing & table ops | Add rows to a table that already feeds results | PASS | findings-simple-B.md |
| S029 | simple | B. Editing & table ops | Delete all rows from a table feeding results | PASS | findings-simple-B.md |
| S030 | simple | B. Editing & table ops | Rename a table that results/graphs reference | PASS | findings-simple-B.md |
| S031 | simple | B. Editing & table ops | Paste a block larger than the grid (row/column expansion) | PASS | findings-simple-B.md (caveat: paste onto live-derived cell overwritten by recompute) |
| S032 | simple | B. Editing & table ops | Undo a multi-cell paste — one step or many? | PASS | findings-simple-B.md |
| S033 | simple | B. Editing & table ops | Redo immediately after a recompute lands | PASS | findings-simple-B.md |
| S034 | simple | B. Editing & table ops | Duplicate a Results sheet, then edit the original's source | PASS | findings-simple-B.md |
| S035 | simple | B. Editing & table ops | Reorder sheets after building dependencies | PASS | findings-simple-B.md |
| S036 | simple | C. Statistical edge cases | Unpaired t-test with a 1-value group | PASS | findings-simple-C.md |
| S037 | simple | C. Statistical edge cases | Unpaired t-test with 3 vs 20 subjects | PASS | findings-simple-C.md |
| S038 | simple | C. Statistical edge cases | t-test where every value is identical (zero variance) | PASS | findings-simple-C.md |
| S039 | simple | C. Statistical edge cases | Paired test with unequal lengths | PASS | findings-simple-C.md |
| S040 | simple | C. Statistical edge cases | Wilcoxon with all ties | PASS | findings-simple-C.md |
| S041 | simple | C. Statistical edge cases | One-way ANOVA with only 2 groups | PASS | findings-simple-C.md |
| S042 | simple | C. Statistical edge cases | ANOVA with an empty group | PASS | findings-simple-C.md |
| S043 | simple | C. Statistical edge cases | Two-way ANOVA unbalanced design | FIXED | findings-simple-C.md |
| S044 | simple | C. Statistical edge cases | Two-way with replication but missing cells | FIXED | findings-simple-C.md |
| S045 | simple | C. Statistical edge cases | Repeated-measures with a subject missing one timepoint | FIXED | findings-simple-C.md |
| S046 | simple | C. Statistical edge cases | Friedman with missing values | GAP-DOCUMENTED | findings-simple-C.md |
| S047 | simple | C. Statistical edge cases | Linear regression with n=2 (saturated, zero residual df) | GAP-DOCUMENTED | findings-simple-C.md |
| S048 | simple | C. Statistical edge cases | Regression with constant X | PASS | findings-simple-C.md |
| S049 | simple | C. Statistical edge cases | Regression with a single leverage-1 outlier | PASS | findings-simple-C.md |
| S050 | simple | C. Statistical edge cases | Degree-4 polynomial on exactly 5 points | FIXED | findings-simple-C.md |
| S051 | simple | C. Statistical edge cases | Weighted regression containing a zero weight | GAP-DOCUMENTED | findings-simple-C.md |
| S052 | simple | C. Statistical edge cases | 4PL on decreasing data (top/bottom swap) | FIXED | findings-simple-C.md |
| S053 | simple | C. Statistical edge cases | 4PL containing x=0 (log-domain trap) | FIXED | findings-simple-C.md |
| S054 | simple | C. Statistical edge cases | customFit with unidentifiable parameters | PASS | findings-simple-C.md |
| S055 | simple | C. Statistical edge cases | Cox with everything censored | FIXED | findings-simple-C.md |
| S056 | simple | C. Statistical edge cases | Cox with simultaneous events | PASS | findings-simple-C.md |
| S057 | simple | C. Statistical edge cases | Kaplan-Meier with a 1-subject group | FIXED | findings-simple-C.md |
| S058 | simple | C. Statistical edge cases | Contingency with a zero margin row/column | FIXED | findings-simple-C.md |
| S059 | simple | C. Statistical edge cases | Fisher exact on tiny counts (n<20) | FIXED | findings-simple-C.md |
| S060 | simple | C. Statistical edge cases | ROC where all values are identical | PASS | findings-simple-C.md |
| S061 | simple | D. Results, chaining & recompute | Chain normality on residuals -> then edit the source data -> re-snapshot? | FIXED | findings-simple-D.md |
| S062 | simple | D. Results, chaining & recompute | Chain fitted-vs-residuals, then change the fit's polynomial degree | FIXED | findings-simple-D.md |
| S063 | simple | D. Results, chaining & recompute | Delete the source Results sheet of a chained result | FIXED | findings-simple-D.md |
| S064 | simple | D. Results, chaining & recompute | Chain from a Results sheet whose arrays are all null | PASS | findings-simple-D.md |
| S065 | simple | D. Results, chaining & recompute | Recompute storm: 10 rapid cell edits -> queue deduplication | PASS | findings-simple-D.md |
| S066 | simple | D. Results, chaining & recompute | Undo across a recompute boundary — stale state consistent? | PASS | findings-simple-D.md |
| S067 | simple | D. Results, chaining & recompute | Autosave firing while an R call is in flight | PASS | findings-simple-D.md |
| S068 | simple | D. Results, chaining & recompute | Load an autosave produced by an older document version | PASS | findings-simple-D.md |
| S069 | simple | D. Results, chaining & recompute | Three-deep chain A->B->C | FIXED | findings-simple-D.md |
| S070 | simple | D. Results, chaining & recompute | Kill the R process mid-computation on the VM -> recovery | PASS | findings-simple-D.md |
| S071 | simple | E. Graphs & layouts | Graph on an empty table | PASS | findings-simple-E.md |
| S072 | simple | E. Graphs & layouts | Graph with exactly 1 point | PASS | findings-simple-E.md |
| S073 | simple | E. Graphs & layouts | Scatter with 10k points -> WebGL switch | PASS | findings-simple-E.md |
| S074 | simple | E. Graphs & layouts | Bar chart with row labels + missing values | PASS | findings-simple-E.md |
| S075 | simple | E. Graphs & layouts | Replicate error bars where some X have n=1 | PASS | findings-simple-E.md |
| S076 | simple | E. Graphs & layouts | Significance brackets from linked ANOVA Tukey | FIXED | findings-simple-E.md |
| S077 | simple | E. Graphs & layouts | Brackets when only one comparison exists | FIXED | findings-simple-E.md |
| S078 | simple | E. Graphs & layouts | Log axis with negative values present | FIXED | findings-simple-E.md |
| S079 | simple | E. Graphs & layouts | Secondary axis with a single series | PASS | findings-simple-E.md |
| S080 | simple | E. Graphs & layouts | Annotations placed, then the data is rescaled | PASS | findings-simple-E.md |
| S081 | simple | E. Graphs & layouts | Apply a bar-chart template to a scatter graph | PASS | findings-simple-E.md |
| S082 | simple | E. Graphs & layouts | Template applied, then the source table is edited | PASS | findings-simple-E.md |
| S083 | simple | E. Graphs & layouts | Violin with n=2 per group | PASS | findings-simple-E.md |
| S084 | simple | E. Graphs & layouts | Survival graph with zero events | FIXED | findings-simple-E.md |
| S085 | simple | E. Graphs & layouts | 2x2 layout with one missing graph -> export | PASS | findings-simple-E.md |
| S086 | simple | F. Persistence & cross-surface | Full round-trip: all sheet types + equations + templates applied | FIXED | findings-simple-F.md |
| S087 | simple | F. Persistence & cross-surface | Browser save -> browser load (server-side naming) | FIXED | findings-simple-F.md |
| S088 | simple | F. Persistence & cross-surface | Desktop-saved file reloaded through the web app | FIXED | findings-simple-F.md |
| S089 | simple | F. Persistence & cross-surface | The original pre-annotations checkpoint project loads unbroken | PASS | findings-simple-F.md |
| S090 | simple | F. Persistence & cross-surface | Project whose results reference a deleted table | PASS | findings-simple-F.md |
| S091 | simple | F. Persistence & cross-surface | Crash simulation -> autosave recovery banner | PASS | findings-simple-F.md |
| S092 | simple | F. Persistence & cross-surface | Hand-crafted project with duplicate sheet ids | FIXED | findings-simple-F.md |
| S093 | simple | F. Persistence & cross-surface | 50-sheet project — navigation and load time | PASS | findings-simple-F.md |
| S094 | simple | F. Persistence & cross-surface | Unicode/quotes/emoji in sheet and column titles -> full pipeline | PASS | findings-simple-F.md |
| S095 | simple | F. Persistence & cross-surface | HTML report export from a 30-sheet project | GAP-DOCUMENTED | findings-simple-F.md |
| S096 | simple | G. Concurrency & environment | Two browser tabs against one server (shared R process) | PASS | findings-simple-G.md |
| S097 | simple | G. Concurrency & environment | Server restart mid-session -> frontend recovery | PASS | findings-simple-G.md |
| S098 | simple | G. Concurrency & environment | Narrow-window rendering of the graph view | GAP-DOCUMENTED | findings-simple-G.md |
| S099 | simple | G. Concurrency & environment | Rapid dialog open/close while an R call is pending | PASS | findings-simple-G.md |
| S100 | simple | G. Concurrency & environment | Save during an in-flight analysis, then crash | PASS | findings-simple-G.md |
| C001 | complex | qPCR & gene expression | Delta-delta Ct full pipeline: import a Ct matrix (6 genes x control/treatment x 3 | GAP-DOCUMENTED | findings-complex-1.md |
| C002 | complex | qPCR & gene expression | Primer efficiency study: 5-point 10-fold dilution series per primer pair; Ct vs | PASS | findings-complex-1.md |
| C003 | complex | qPCR & gene expression | Technical-triplicate QC: three Ct values per sample-gene; derive per-row CV%; | GAP-DOCUMENTED | findings-complex-1.md |
| C004 | complex | qPCR & gene expression | Induction time course: 0/1/3/6/12/24 h, n=4 per timepoint; repeated-measures | GAP-DOCUMENTED | findings-complex-1.md |
| C005 | complex | qPCR & gene expression | Reference-gene validation: 3 candidate housekeepers across 5 conditions; | PASS | findings-complex-1.md |
| C006 | complex | qPCR & gene expression | No-template-control QC: NTC Ct distribution vs sample Ct; Mann-Whitney; flag any | PASS | findings-complex-1.md |
| C007 | complex | qPCR & gene expression | 24-gene expression screen: multiple t-test matrix across all genes with BH | GAP-DOCUMENTED | findings-complex-1.md |
| C008 | complex | qPCR & gene expression | Volcano-style summary: derive per-gene log2 fold change and -log10(p) from a | GAP-DOCUMENTED | findings-complex-1.md |
| C009 | complex | qPCR & gene expression | Droplet digital PCR: positive-partition counts per lane; concentration estimates | PASS | findings-complex-1.md |
| C010 | complex | qPCR & gene expression | ChIP-qPCR: percent input = 2^(Ct_input - Ct_IP) x dilution via derived columns; | PASS | findings-complex-1.md |
| C011 | complex | Western blots & protein quantification | Densitometry pipeline: background-subtracted band intensities; normalize to | PASS | findings-complex-2.md |
| C012 | complex | Western blots & protein quantification | Phospho/total ratio: paired phospho and total bands; ratio per sample; paired | PASS | findings-complex-2.md |
| C013 | complex | Western blots & protein quantification | Phosphorylation time course: 6 timepoints of densitometry; repeated-measures | PASS | findings-complex-2.md |
| C014 | complex | Western blots & protein quantification | Pulse-chase half-life: band intensity vs chase hours; exponential-decay nlreg; | PASS | findings-complex-2.md |
| C015 | complex | Western blots & protein quantification | Protein quantitation: BCA/Bradford standards, linear fit, unknown interpolation — | GAP-DOCUMENTED (native back-calculation blocked) | findings-complex-2.md |
| C016 | complex | Western blots & protein quantification | Purification table: per-step total protein and activity; derive specific activity, | PASS | findings-complex-2.md |
| C017 | complex | Western blots & protein quantification | Co-immunoprecipitation: pulldown/input ratios across 3 conditions; ANOVA with | PASS | findings-complex-2.md |
| C018 | complex | Western blots & protein quantification | Multiplex cytokine panel: 6 analytes, each its own 4PL standard curve on its own | PASS | findings-complex-2.md |
| C019 | complex | ELISA & immunoassays | Sandwich ELISA: 8 standards in duplicate; CV% filter on replicates; 4PL fit; | GAP-DOCUMENTED (native QC/inversion blocked) | findings-complex-2.md |
| C020 | complex | ELISA & immunoassays | Parallel-line potency: test and reference standard curves; ANCOVA slope | GAP-DOCUMENTED (native relative-potency CI blocked) | findings-complex-2.md |
| C021 | complex | ELISA & immunoassays | Spike recovery: 3 spike levels into 2 sample matrices; recovery percentage | PASS | findings-complex-2.md |
| C022 | complex | ELISA & immunoassays | Lot-to-lot bridging: 30 patient samples on two antibody lots; paired t-test + | PASS | findings-complex-2.md |
| C023 | complex | ELISA & immunoassays | Dilution linearity: serial dilutions of high samples; observed/expected recovery; | PASS | findings-complex-2.md |
| C024 | complex | ELISA & immunoassays | Calibration bridging: 6 calibrator levels old vs new formulation; Deming | PASS | findings-complex-2.md |
| C025 | complex | Enzyme kinetics | Textbook Michaelis-Menten: 10 substrate concentrations in triplicate; | PASS | findings-complex-3.md |
| C026 | complex | Enzyme kinetics | Substrate inhibition: rates decrease at high [S]; custom equation | PASS | findings-complex-3.md |
| C027 | complex | Enzyme kinetics | Lineweaver-Burk linearization: derive 1/v and 1/[S] columns; linear regression; | GAP-DOCUMENTED (in-app derived step impossible; precomputed workaround used) | findings-complex-3.md |
| C028 | complex | Enzyme kinetics | Eadie-Hofstee: v vs v/[S] via derived columns; slope = -Km; same comparison as | PASS | findings-complex-3.md |
| C029 | complex | Enzyme kinetics | Competitive inhibition series: rates at 5 inhibitor concentrations; Km(app) per | PASS | findings-complex-3.md |
| C030 | complex | Enzyme kinetics | Allosteric sigmoid kinetics: allostericSigmoid fit; Hill coefficient h with CI; | PASS | findings-complex-3.md |
| C031 | complex | Enzyme kinetics | Thermal stability: residual activity vs temperature for two enzymes; gaussian | PASS | findings-complex-3.md |
| C032 | complex | Enzyme kinetics | pH-rate profile: activity vs pH; bell-shaped fit; optimal pH with CI. | PASS | findings-complex-3.md |
| C033 | complex | Enzyme kinetics | Progress curves to initial rates: 6 early timepoints per substrate on separate | GAP-DOCUMENTED (in-app derived step impossible; precomputed workaround used) | findings-complex-3.md |
| C034 | complex | Enzyme kinetics | Single-turnover kcat/KM: kobs from exponential-decay fits per enzyme | PASS | findings-complex-3.md |
| C035 | complex | Dose-response & pharmacology | Cytotoxicity IC50: 10 doses x 8 replicates; blank-correct; normalize to vehicle | GAP-DOCUMENTED | findings-complex-4.md |
| C036 | complex | Dose-response & pharmacology | Two-compound comparison: independent 4PL fits; compare log(IC50) replicates; | PASS | findings-complex-4.md |
| C037 | complex | Dose-response & pharmacology | Partial vs full agonist: compare the Emax (top) parameters across fits; discuss | PASS | findings-complex-4.md |
| C038 | complex | Dose-response & pharmacology | Hormetic bell-shaped response: gaussian fit; peak-dose position with CI. | PASS | findings-complex-4.md |
| C039 | complex | Dose-response & pharmacology | MTT viability pipeline: subtract blanks; normalize to vehicle; 4PL; generate the | GAP-DOCUMENTED | findings-complex-4.md |
| C040 | complex | Dose-response & pharmacology | Chou-Talalay combination index: single-drug fractional effects from two 4PL fits; | GAP-DOCUMENTED | findings-complex-4.md |
| C041 | complex | Dose-response & pharmacology | Time-kill curves: log10 CFU vs hours per antibiotic; kill-rate slopes; ANOVA on | PASS | findings-complex-4.md |
| C042 | complex | Dose-response & pharmacology | Therapeutic index: ED50 and TD50 from two 4PL fits; derive the ratio; note the | GAP-DOCUMENTED | findings-complex-4.md |
| C043 | complex | Microbiology & growth | Bacterial growth curves: OD600 every 15 min; log2 transform; growth rate from | PASS | findings-complex-5.md |
| C044 | complex | Microbiology & growth | Media comparison: growth curves in 4 media x triplicate; per-curve growth | PASS | findings-complex-5.md |
| C045 | complex | Microbiology & growth | Strain competition: ratio of two strains across serial passages; ln(ratio) vs | PASS | findings-complex-5.md |
| C046 | complex | Microbiology & growth | Mammalian proliferation: 6-day counts for 3 cell lines; exponential fit per | PASS | findings-complex-5.md |
| C047 | complex | Microbiology & growth | Scratch wound closure: percent confluence over time per genotype; migration | PASS | findings-complex-5.md |
| C048 | complex | Microbiology & growth | Biofilm assay: crystal-violet OD per strain; ANOVA + Levene homogeneity; fall | PASS | findings-complex-5.md |
| C049 | complex | Microbiology & growth | MIC determination: 2-fold dilution series with binary growth outcomes; logistic | PASS | findings-complex-5.md |
| C050 | complex | Microbiology & growth | Bactericidal validation: paired plating counts before/after treatment; | PASS (R CI defect fixed this batch) | findings-complex-5.md |
| C051 | complex | Microbiology & growth | Quorum sensing: luminescence normalized to OD; peak timing per condition; | PASS | findings-complex-5.md |
| C052 | complex | Microbiology & growth | Checkerboard interaction panel: fractional inhibitory concentration indices from | PASS | findings-complex-5.md |
| C053 | complex | Cell biology & flow cytometry | Flow percent-positive: proportions across conditions; arcsin-square-root derived | GAP-DOCUMENTED | findings-complex-6.md |
| C054 | complex | Cell biology & flow cytometry | Cell-cycle distribution: G1/S/G2-M fractions per condition; goodness-of-fit | PASS | findings-complex-6.md |
| C055 | complex | Cell biology & flow cytometry | Apoptosis quadrants: live/early/late/dead counts per condition; collapse to | PASS | findings-complex-6.md |
| C056 | complex | Cell biology & flow cytometry | Transfection optimization: GFP-positive fractions across 5 reagent conditions; | GAP-DOCUMENTED | findings-complex-6.md |
| C057 | complex | Cell biology & flow cytometry | Colony formation: seeding density and colony counts; plating efficiency and | GAP-DOCUMENTED | findings-complex-6.md |
| C058 | complex | Cell biology & flow cytometry | Wound assay pseudoreplication: multiple fields nested within wells; mixed | PASS | findings-complex-6.md |
| C059 | complex | Cell biology & flow cytometry | Organoid growth: size over 14 days, 3 lines, 3 batches; mixed model; per-line | GAP-DOCUMENTED | findings-complex-6.md |
| C060 | complex | Cell biology & flow cytometry | EdU proliferation index: percent EdU-positive nuclei; compare transformation | FIXED | findings-complex-6.md |
| C061 | complex | Cell biology & flow cytometry | Transwell migration: counts per field per condition; nested mixed model; | PASS | findings-complex-6.md |
| C062 | complex | Cell biology & flow cytometry | Drug washout recovery: signal recovery to baseline percentage after washout; | PASS | findings-complex-6.md |
| C063 | complex | Signaling, imaging & physiology | Calcium imaging: peak dF/F0 per cell, cells nested within 3 coverslips per | GAP-DOCUMENTED | findings-complex-7.md |
| C064 | complex | Signaling, imaging & physiology | Calcium dose-response: agonist log-dose vs peak response; 4PL; EC50 per | PASS | findings-complex-7.md |
| C065 | complex | Signaling, imaging & physiology | FRAP: fluorescence recovery after bleaching; exponential recovery fit; mobile | PASS | findings-complex-7.md |
| C066 | complex | Signaling, imaging & physiology | Current-voltage relations: current vs command voltage from -80 to +80 mV; | GAP-DOCUMENTED | findings-complex-7.md |
| C067 | complex | Signaling, imaging & physiology | Channel activation curves: conductance vs voltage; Boltzmann custom equation | PASS | findings-complex-7.md |
| C068 | complex | Signaling, imaging & physiology | Immunofluorescence quantification: per-cell mean intensities nested within | PASS | findings-complex-7.md |
| C069 | complex | Signaling, imaging & physiology | Motility tracking: median speeds per genotype; Mann-Whitney (non-normal | PASS | findings-complex-7.md |
| C070 | complex | Signaling, imaging & physiology | Synaptic event analysis: inter-event intervals (heavily skewed); log transform; | PASS | findings-complex-7.md |
| C071 | complex | Omics & multi-factor designs | RNA-seq subset validation: normalized counts for 20 genes x 2 conditions; | PASS | findings-complex-8.md |
| C072 | complex | Omics & multi-factor designs | Targeted metabolomics: peak areas; normalize to an internal standard via | PASS | findings-complex-8.md |
| C073 | complex | Omics & multi-factor designs | Lipidomics PCA: 12 samples x 40 lipid species; PCA with unit scaling; variance | GAP-DOCUMENTED | findings-complex-8.md |
| C074 | complex | Omics & multi-factor designs | Proteomics label-free: raw intensities; log2 transform; multiple t-test matrix | PASS | findings-complex-8.md |
| C075 | complex | Omics & multi-factor designs | Phosphoproteomics time course: 6 timepoints x 4 replicates per site; repeated | PASS | findings-complex-8.md |
| C076 | complex | Omics & multi-factor designs | 16S relative abundance: phylum-level proportions across treatments; | PASS | findings-complex-8.md |
| C077 | complex | Omics & multi-factor designs | Cross-platform validation: 12 genes measured by microarray and qPCR; log2 fold | PASS | findings-complex-8.md |
| C078 | complex | Omics & multi-factor designs | Flow panel screening: 8 markers x 2 groups; multiple t-test matrix with Holm; | GAP-DOCUMENTED | findings-complex-8.md |
| C079 | complex | Stability, validation & QC | Freeze-thaw stability: aliquots through 0-3 cycles; repeated-measures ANOVA + | PASS | findings-complex-9.md |
| C080 | complex | Stability, validation & QC | Bench stability: samples held 0/2/4/8 h; exponential decay fit; percent | PASS | findings-complex-9.md |
| C081 | complex | Stability, validation & QC | Dilution linearity: 5 serial dilutions; observed/expected recovery; linear | PASS | findings-complex-9.md |
| C082 | complex | Stability, validation & QC | Matrix effect: spikes into buffer vs serum; ANCOVA parallel-slope test; report | PASS | findings-complex-9.md |
| C083 | complex | Stability, validation & QC | Inter-day precision: 3 days x 3 operators x 2 concentration levels; two-way | PASS | findings-complex-9.md |
| C084 | complex | Stability, validation & QC | LOD/LOQ estimation: 12 blanks plus low calibrators; mean + 3SD and mean + 10SD | PASS | findings-complex-9.md |
| C085 | complex | Stability, validation & QC | Outlier policy audit: 20 plates x triplicates; Grubbs sweep across every | PASS | findings-complex-9.md |
| C086 | complex | Stability, validation & QC | Instrument comparison: 40 samples on two readers; Deming + Passing-Bablok + | PASS | findings-complex-9.md |
| C087 | complex | Stability, validation & QC | Robustness mini-DoE: pH +/-0.2 and temperature +/-2 degrees in a 2x2 design; | PASS | findings-complex-9.md |
| C088 | complex | Stability, validation & QC | Reference range establishment: 120 healthy donor values; Shapiro-Wilk; ROUT | GAP-DOCUMENTED (High: describe CI is a mean-CI, not a reference interval) | findings-complex-9.md |
| C089 | complex | Assay development & reporting | Model discrimination: same binding dataset fit as 4PL and as 5PL (custom | PASS | findings-complex-10.md |
| C090 | complex | Assay development & reporting | Weighting comparison: unweighted vs 1/y^2-weighted standard curve (custom | GAP-DOCUMENTED | findings-complex-10.md |
| C091 | complex | Assay development & reporting | Cross-species parallelism: dilution curves from 4 species; ANCOVA slope | PASS | findings-complex-10.md |
| C092 | complex | Assay development & reporting | Potency assignment: parallel-line relative potency with 95% CI against an | GAP-DOCUMENTED | findings-complex-10.md |
| C093 | complex | Assay development & reporting | Kd panel: 6 ligands each fit to a one-site binding isotherm; assemble a | PASS | findings-complex-10.md |
| C094 | complex | Assay development & reporting | Mutant turnover benchmark: kcat for 5 enzyme mutants; ANOVA + Tukey; ranked | PASS | findings-complex-10.md |
| C095 | complex | Assay development & reporting | Stability budget: exponential decay fits at 4 storage conditions; derive t90 = | PASS | findings-complex-10.md |
| C096 | complex | Assay development & reporting | Cross-run normalization: 3 experimental runs normalized to one reference run; | PASS | findings-complex-10.md |
| C097 | complex | Assay development & reporting | Calibration drift audit: standards re-measured every 10 unknowns across a | PASS | findings-complex-10.md |
| C098 | complex | Assay development & reporting | Full study assembly: 12 sheets spanning qPCR, Western, ELISA and kinetics; | FIXED (Layout sheets render in report; section count consistent) | findings-complex-10.md |
| C099 | complex | Assay development & reporting | Teaching template pack: build 5 graph templates (bar, dose-response, survival, | PASS | findings-complex-10.md |
| C100 | complex | Assay development & reporting | Blinded analysis round: anonymize treatment labels at import; run the full | FIXED (rename → stale → rebind → refresh; brackets restored) | findings-complex-10.md |


---

## Campaign final tally

| Suite | PASS | FIXED | GAP-DOCUMENTED | Total |
|---|---|---|---|---|
| Simple (protocol/logic) | 62 | 30 | 8 | 100 |
| Complex (scientific E2E) | 72 | 3 | 25 | 100 |
| **Total** | **134** | **33** | **33** | **200** |

All 200 workflows walked end-to-end through the real application code paths.
Every FIXED verdict is a bug that was found, fixed, and re-verified with a
reproducible test. Every GAP-DOCUMENTED verdict is a genuine product gap with
severity and minimal remedy — consolidated in docs/KNOWN-LIMITATIONS.md.

Independent verification across batches: 2,700+ base-R/reference checks, all
passing against the production code at ship time. Final suites at close:
746 vitest / 74 R / 101 e2e / 7 Rust.
