suppressWarnings(suppressMessages(library(jsonlite)))
fx <- "qa/complex-4/fixtures"
reqs <- list()
add <- function(key, method, params) reqs[[length(reqs)+1L]] <<- list(id=length(reqs)+1L,key=key,method=method,params=params)
flat <- function(d, ys) list(x=rep(d[[1]], times=length(ys)), y=unlist(lapply(ys, function(j) d[[j]]), use.names=FALSE))
# C035 normalize
raw <- read.csv(file.path(fx,"c035_cytotoxicity_raw.csv"), check.names=FALSE)
blank <- read.csv(file.path(fx,"c035_blank_wells.csv"), check.names=FALSE)
bm <- rowMeans(blank[,2:5])
norm <- raw
for (j in 2:9) norm[[j]] <- (raw[[j]]-bm[j-1]) / mean((raw[[j]]-bm[j-1])[raw[[1]]==0]) * 100
f <- flat(norm,2:9)
add("c035", "nlreg", list(x=f$x,y=f$y,model="fourPL",ciWidth=95))
lx <- log10(f$x); lx[f$x==0] <- min(log10(f$x[f$x>0]))-1
add("c035_custom", "customFit", list(x=lx,y=f$y,equation="Bottom + (Top-Bottom)/(1+10^((x-logIC50)*Hill))",starts=list(Bottom=0,Top=100,logIC50=log10(.28),Hill=1),ciWidth=95))
# C036
for (compound in c("a","b")) {
 d <- read.csv(file.path(fx,paste0("c036_compound_",compound,".csv")),check.names=FALSE)
 for (e in 1:5) {
  sub <- d[d$Experiment==e,]
  fe <- list(x=rep(sub[[2]],times=3), y=unlist(lapply(3:5,function(j)sub[[j]]),use.names=FALSE))
  add(paste0("c036",compound,"_e",e),"nlreg",list(x=fe$x,y=fe$y,model="fourPL",ciWidth=95))
 }
 fa <- list(x=rep(d[[2]],times=3),y=unlist(lapply(3:5,function(j)d[[j]]),use.names=FALSE))
 add(paste0("c036",compound,"_all"),"nlreg",list(x=fa$x,y=fa$y,model="fourPL",ciWidth=95))
}
# C037
d <- read.csv(file.path(fx,"c037_agonists.csv"),check.names=FALSE)
for (nm in c("full","partial")) {
 ys <- if(nm=="full") 2:5 else 6:9
 f<-flat(d,ys); add(paste0("c037_",nm),"nlreg",list(x=f$x,y=f$y,model="fourPL",ciWidth=95))
}
# C038
d <- read.csv(file.path(fx,"c038_hormesis.csv"),check.names=FALSE); f<-flat(d,2:5)
add("c038","nlreg",list(x=f$x,y=f$y,model="gaussian",ciWidth=95))
# C039 normalize
raw <- read.csv(file.path(fx,"c039_mtt_raw.csv"),check.names=FALSE)
blank <- read.csv(file.path(fx,"c039_mtt_blanks.csv"),check.names=FALSE)
bm<-rowMeans(blank[,2:4]); norm<-raw
for(j in 2:7) norm[[j]] <- (raw[[j]]-bm[j-1])/mean((raw[[j]]-bm[j-1])[raw[[1]]==0])*100
f<-flat(norm,2:7); add("c039","nlreg",list(x=f$x,y=f$y,model="fourPL",ciWidth=95))
# C040 singles
for(nm in c("a","b")) {d<-read.csv(file.path(fx,paste0("c040_single_",nm,".csv")),check.names=FALSE);f<-flat(d,2:5);add(paste0("c040",nm),"nlreg",list(x=f$x,y=f$y,model="fourPL",ciWidth=95))}
# C042
d<-read.csv(file.path(fx,"c042_therapeutic_index.csv"),check.names=FALSE)
for(nm in c("efficacy","toxicity")){ys<-if(nm=="efficacy")2:5 else 6:9;f<-flat(d,ys);add(paste0("c042",nm),"nlreg",list(x=f$x,y=f$y,model="fourPL",ciWidth=95))}
# C041 linreg slopes
d<-read.csv(file.path(fx,"c041_time_kill_cfu.csv"),check.names=FALSE)
slopes<-list()
for(j in 2:17){l<-log10(d[[j]]); fit<-lm(l~d[[1]]); slopes[[names(d)[j]]]<-unname(coef(fit)[2]); add(paste0("c041_",names(d)[j]),"linreg",list(x=d[[1]],y=l,ciWidth=95))}
input<-tempfile();output<-tempfile();err<-tempfile()
writeLines(vapply(reqs,function(r)toJSON(list(id=r$id,method=r$method,params=r$params),auto_unbox=TRUE,digits=NA,na="null",null="null"),character(1)),input)
status<-system2("Rscript","r/darkn.R",stdin=input,stdout=output,stderr=err)
cat("status",status,"\n"); if(status!=0) cat(readLines(err),sep="\n")
lines<-readLines(output,warn=FALSE); res<-lapply(lines,function(z)fromJSON(z,simplifyVector=FALSE))
for(r in res){
 if(!isTRUE(r$ok)){cat("ERR",r$id,r$error,"\n");next}
 key<-reqs[[r$id]]$key; cat("\n###",key,"\n")
 if(!is.null(r$result$params)) for(p in r$result$params) cat(p$name,":",p$estimate,"se",p$se,"CI",p$ciLow,p$ciHigh,"\n")
 if(!is.null(r$result$slope)) cat("slope",r$result$slope,"CI",r$result$ciLow,r$result$ciHigh,"\n")
 if(!is.null(r$result$note)) cat("NOTE",r$result$note,"\n")
 if(!is.null(r$result$r2)) cat("r2",r$result$r2,"\n")
}
cat("\nC041 base slopes\n");print(unlist(slopes))