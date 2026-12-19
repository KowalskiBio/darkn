suppressWarnings(suppressMessages({library(jsonlite);library(lme4);library(emmeans)}))
source("r/darkn.R")
fx<-function(n)read.csv(file.path("qa/complex-7/fixtures",n),check.names=FALSE)
# C064 xmid t test
d<-fx("c064_calcium_dose.csv"); xm<-list()
for(g in c("WT","KO"))for(r in 1:4){s<-d[d$Genotype==g&d$Replicate==r,];res<-dispatch("nlreg",list(x=s$Dose_M,y=s$Peak_dF_F0,model="fourPL",ciWidth=95));p<-sapply(res$params,function(z)z$estimate);names(p)<-sapply(res$params,function(z)z$name);xm[[paste(g,r)]]<-p[["xmid"]]}
w<-unlist(xm[grep("WT",names(xm))]);k<-unlist(xm[grep("KO",names(xm))]);tt<-t.test(w,k)
cat("C064 xmid WT",w,"\nKO",k,"\nt",tt$statistic,"df",tt$parameter,"p",tt$p.value,"diff",tt$estimate[1]-tt$estimate[2],"CI",tt$conf.int,"geoEC50",10^mean(w),10^mean(k),"ratio",10^(mean(k)-mean(w)),"\n")
# pooled fits
for(g in c("WT","KO")){s<-d[d$Genotype==g,];res<-dispatch("nlreg",list(x=s$Dose_M,y=s$Peak_dF_F0,model="fourPL",ciWidth=95));p<-sapply(res$params,function(z)z$estimate);names(p)<-sapply(res$params,function(z)z$name);ci<-sapply(res$params,function(z)c(z$ciLow,z$ciHigh));colnames(ci)<-sapply(res$params,function(z)z$name);cat("C064 pooled",g,"xmid",p[["xmid"]],"CI",ci[,"xmid"],"EC50",10^p[["xmid"]],"r2",res$r2,"\n")}
# C066
iv<-fx("c066_iv.csv");slopes<-list()
for(cell in unique(iv$Sweep)){s<-iv[iv$Sweep==cell,];res<-dispatch("linreg",list(x=s$Voltage_mV,y=s$Current_pA,ciWidth=95));slopes[[cell]]<-res}
for(cond in c("Control","Drug")){s<-iv[iv$Condition==cond,];res<-dispatch("linreg",list(x=s$Voltage_mV,y=s$Current_pA,ciWidth=95));cat("C066 pooled",cond,"slope",res$slope,"CI",res$ciSlopeLow,res$ciSlopeHigh,"r2",res$r2,"p",res$p,"\n")}
cat("C066 per-cell slopes\n");for(n in names(slopes))cat(n,slopes[[n]]$slope,"CI",slopes[[n]]$ciSlopeLow,slopes[[n]]$ciSlopeHigh,"\n")
c<-unique(iv$Sweep[iv$Condition=="Control"]);d2<-unique(iv$Sweep[iv$Condition=="Drug"]);tt<-t.test(sapply(slopes[c],function(r)r$slope),sapply(slopes[d2],function(r)r$slope));cat("C066 slope t",tt$statistic,"df",tt$parameter,"p",tt$p.value,"diff",tt$estimate[1]-tt$estimate[2],"CI",tt$conf.int,"\n")
# C068 exact
im<-fx("c068_immunofluorescence.csv");tt<-t.test(MeanIntensity~Condition,data=im);cat("C068 naive t",tt$statistic,"df",tt$parameter,"p",tt$p.value,"diff",tt$estimate[1]-tt$estimate[2],"CI",tt$conf.int,"\n")
mm<-dispatch("mixedModel",list(y=im$MeanIntensity,group=im$Condition,subject=im$Image));cat("C068 fixed\n");for(r in mm$fixedEffects)cat(r$name,r$estimate,r$se,r$t,"\n")
# C070 log t values
ei<-fx("c070_iei.csv");for(tr in c("raw","ln","log10")){a<-if(tr=="raw")ei$Control_IEI_s else if(tr=="ln")log(ei$Control_IEI_s) else log10(ei$Control_IEI_s);b<-if(tr=="raw")ei$Drug_IEI_s else if(tr=="ln")log(ei$Drug_IEI_s) else log10(ei$Drug_IEI_s);tt<-t.test(a,b);cat("C070",tr,"t",tt$statistic,"df",tt$parameter,"p",tt$p.value,"diff",tt$estimate[1]-tt$estimate[2],"CI",tt$conf.int,"\n")}
