suppressWarnings(suppressMessages(library(jsonlite)))
d<-read.csv('qa/complex-4/fixtures/c042_therapeutic_index.csv')
flat<-function(ys)list(x=rep(d[[1]],times=length(ys)),y=unlist(lapply(ys,function(j)d[[j]]),use.names=FALSE))
reqs<-list();for(nm in c('eff','tox')){f<-flat(if(nm=='eff')2:5 else 6:9);reqs[[length(reqs)+1]]<-list(id=length(reqs)+1,method='nlreg',params=list(x=f$x,y=f$y,model='fourPL',ciWidth=95))}
i<-tempfile();o<-tempfile();e<-tempfile();writeLines(vapply(reqs,function(r)toJSON(r,auto_unbox=T,digits=NA),character(1)),i);s<-system2('Rscript','r/darkn.R',stdin=i,stdout=o,stderr=e);str(fromJSON(readLines(o)[1],simplifyVector=FALSE),max.level=2)
