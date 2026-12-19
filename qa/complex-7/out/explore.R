suppressWarnings(suppressMessages({library(jsonlite); library(lme4); library(emmeans)}))
source("r/darkn.R")
fx <- function(n) read.csv(file.path("qa/complex-7/fixtures", n), check.names=FALSE)
# C064 per replicate 4PL
d <- fx("c064_calcium_dose.csv")
for (g in c("WT","KO")) for (r in 1:4) {
  s <- d[d$Genotype==g & d$Replicate==r,]
  res <- tryCatch(dispatch("nlreg", list(x=s$Dose_M, y=s$Peak_dF_F0, model="fourPL", ciWidth=95)), error=function(e)e)
  if (inherits(res,"error")) { cat(g,r,"ERR",conditionMessage(res),"\n") } else {
    p <- sapply(res$params, function(z) z$estimate); names(p)<-sapply(res$params,function(z)z$name)
    cat(g,r,"note:",if(!is.null(res$note)) res$note else "none","xmid",p[["xmid"]],"scal",p[["scal"]],"A",p[["A"]],"B",p[["B"]],"r2",res$r2,"\n")
  }
}
# C067 one cell default custom fit and alternatives
a <- fx("c067_activation.csv")
s <- a[a$Cell=="cell1" & a$Condition=="Control",]
for (st in list(NULL, list(V50=-35,k=7), list(V50=0,k=1), list(V50=30,k=10), list(V50=0,k=100), list(V50=-35,k=-5))) {
  res <- tryCatch(dispatch("customFit", list(x=s$Voltage_mV,y=s$G_Gmax,equation="1/(1+exp((V50-x)/k))",starts=st,ciWidth=95)), error=function(e)e)
  if (inherits(res,"error")) cat("start",if(is.null(st))"default" else paste(unlist(st),collapse=","),"ERR",conditionMessage(res),"\n") else {
    p<-sapply(res$params,function(z)z$estimate);names(p)<-sapply(res$params,function(z)z$name)
    cat("start",if(is.null(st))"default" else paste(unlist(st),collapse=","),"V50",p[["V50"]],"k",p[["k"]],"r2",res$r2,"iters",res$iterations,"\n")
  }
}
# C063 mixed models
c <- fx("c063_calcium_cells.csv"); c$df <- (c$Fpeak-c$F0)/c$F0
for (subj in c("Coverslip","Animal")) {
  res <- dispatch("mixedModel", list(y=c$df, group=c$Condition, subject=c[[subj]]))
  cat("C063 subject",subj,"n",res$n,"nSubj",res$nSubjects,"varS",res$varSubject,"varR",res$varResidual,"p",res$groupEffect$p,"f",res$groupEffect$f,"\n")
}
cat("C063 naive t", t.test(df~Condition,data=c)$p.value,"\n")
means <- aggregate(df~Animal+Condition,data=c,FUN=mean)
cat("C063 animal means t",t.test(df~Condition,data=means)$p.value,"\n")
