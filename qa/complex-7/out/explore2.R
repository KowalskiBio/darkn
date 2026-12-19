suppressWarnings(suppressMessages({library(jsonlite); library(lme4); library(emmeans)}))
source("r/darkn.R")
fx <- function(n) read.csv(file.path("qa/complex-7/fixtures", n), check.names=FALSE)
# C065 per-cell FRAP fits
f <- fx("c065_frap.csv"); f <- f[f$Time_s>=0,]
halves <- list(); mobs <- list()
for (cell in unique(f$Cell)) {
 s<-f[f$Cell==cell,]
 res<-dispatch("customFit",list(x=s$Time_s,y=s$NormalizedF,equation="B-A*exp(-k*x)",starts=list(B=0.9,A=0.85,k=0.05),ciWidth=95))
 p<-sapply(res$params,function(z)z$estimate);names(p)<-sapply(res$params,function(z)z$name)
 cond<-s$Condition[1]; halves[[cell]]<-log(2)/p[["k"]]; mobs[[cell]]<-p[["B"]]
 cat("C065",cell,cond,"B",p[["B"]],"k",p[["k"]],"tHalf",log(2)/p[["k"]],"r2",res$r2,"\n")
}
w <- unique(f$Cell[f$Condition=="WT"]); m <- unique(f$Cell[f$Condition=="Mutant"])
cat("C065 B t",t.test(unlist(mobs[w]),unlist(mobs[m]))$p.value,"half t",t.test(unlist(halves[w]),unlist(halves[m]))$p.value,"\n")
# C066 per-cell slopes + ancova
iv <- fx("c066_iv.csv")
slopes<-list(); ints<-list()
for (cell in unique(iv$Sweep)) {s<-iv[iv$Sweep==cell,]; fit<-lm(Current_pA~Voltage_mV,data=s); slopes[[cell]]<-coef(fit)[2]; ints[[cell]]<-coef(fit)[1]}
c<-unique(iv$Sweep[iv$Condition=="Control"]); d<-unique(iv$Sweep[iv$Condition=="Drug"])
cat("C066 slope t",t.test(unlist(slopes[c]),unlist(slopes[d]))$p.value,"means",mean(unlist(slopes[c])),mean(unlist(slopes[d])),"\n")
an<-dispatch("ancova",list(x=iv$Voltage_mV,y=iv$Current_pA,groups=iv$Condition,interaction=TRUE,ciWidth=95))
for (r in an$coefTable) cat("ANCOVA",r$name,"est",r$estimate,"se",r$se,"p",r$p,"hasCI",!is.null(r$ciLow),"\n")
cat("ANCOVA overall p",an$p,"model",an$model,"\n")
an0<-dispatch("ancova",list(x=iv$Voltage_mV,y=iv$Current_pA,groups=iv$Condition,ciWidth=95))
cat("ANCOVA no interaction model",an0$model,"\n")
for (r in an0$coefTable) cat("ANCOVA0",r$name,"est",r$estimate,"p",r$p,"\n")
# C067 per-cell fits default and paired t
ac <- fx("c067_activation.csv"); pars<-list()
for (cell in unique(ac$Cell)) for (cond in c("Control","Drug")) {
 s<-ac[ac$Cell==cell & ac$Condition==cond,]
 res<-dispatch("customFit",list(x=s$Voltage_mV,y=s$G_Gmax,equation="1/(1+exp((V50-x)/k))",ciWidth=95))
 p<-sapply(res$params,function(z)z$estimate);names(p)<-sapply(res$params,function(z)z$name)
 pars[[paste(cell,cond)]]<-p
}
for (cond in c("Control","Drug")) cat("C067",cond,"V50 mean",mean(sapply(pars[grep(cond,names(pars))],function(p)p[["V50"]])),"k mean",mean(sapply(pars[grep(cond,names(pars))],function(p)p[["k"]])),"\n")
v50c<-sapply(pars[grep("Control",names(pars))],function(p)p[["V50"]]);v50d<-sapply(pars[grep("Drug",names(pars))],function(p)p[["V50"]]);
kc<-sapply(pars[grep("Control",names(pars))],function(p)p[["k"]]);kd<-sapply(pars[grep("Drug",names(pars))],function(p)p[["k"]]);
cat("C067 paired V50",t.test(v50c,v50d,paired=TRUE)$p.value,"k",t.test(kc,kd,paired=TRUE)$p.value,"\n")
# C068
im <- fx("c068_immunofluorescence.csv")
cat("C068 naive t",t.test(MeanIntensity~Condition,data=im)$p.value,"\n")
mm<-dispatch("mixedModel",list(y=im$MeanIntensity,group=im$Condition,subject=im$Image))
cat("C068 mixed p",mm$groupEffect$p,"varS",mm$varSubject,"varR",mm$varResidual,"ICC",mm$varSubject/(mm$varSubject+mm$varResidual),"\n")
imeans<-aggregate(MeanIntensity~Image+Condition,data=im,FUN=mean)
cat("C068 image t",t.test(MeanIntensity~Condition,data=imeans)$p.value,"\n")
# C069
sp<-fx("c069_motility.csv"); w<-sp$MedianSpeed_um_min[sp$Genotype=="WT"];m<-sp$MedianSpeed_um_min[sp$Genotype=="MUT"]
wt<-wilcox.test(w,m); cat("C069 MW U",wt$statistic,"p",wt$p.value,"rb",2*wt$statistic/(length(w)*length(m))-1,"t",t.test(w,m)$p.value,"shapiro",shapiro.test(w)$p.value,shapiro.test(m)$p.value,"medians",median(w),median(m),"\n")
# C070
iei<-fx("c070_iei.csv"); ctl<-iei$Control_IEI_s; drg<-iei$Drug_IEI_s
cat("C070 raw t",t.test(ctl,drg)$p.value,"log t",t.test(log(ctl),log(drg))$p.value,"geo",exp(mean(log(ctl))),exp(mean(log(drg))),"ratio",exp(mean(log(drg))-mean(log(ctl))),"MW",wilcox.test(ctl,drg)$p.value,"shapiro raw",shapiro.test(ctl)$p.value,"log",shapiro.test(log(ctl))$p.value,"\n")
