suppressWarnings(suppressMessages(library(jsonlite)))
fx <- "qa/complex-4/fixtures"
read_fx <- function(n) read.csv(file.path(fx,n),check.names=FALSE)
flat <- function(d, ys) list(x=rep(d[[1]],times=length(ys)), y=unlist(lapply(ys,function(j)d[[j]]),use.names=FALSE))
logx <- function(x){p<-x[x>0]; fl<-min(log10(p))-1; ifelse(x>0,log10(x),fl)}
fit4 <- function(f){ lx<-logx(f$x); d<-data.frame(x=lx,y=f$y); fit<-nls(y~SSfpl(x,A,B,xmid,scal),data=d,control=nls.control(maxiter=200,tol=1e-6,minFactor=1/2^20,warnOnly=FALSE)); fit }
raw<-read_fx("c035_cytotoxicity_raw.csv"); blank<-read_fx("c035_blank_wells.csv"); bm<-rowMeans(blank[,2:5]); norm<-raw
for(j in 2:9){corr<-raw[[j]]-bm[j-1]; norm[[j]]<-corr/corr[raw[[1]]==0]*100}
f<-flat(norm,2:9); fit<-fit4(f); print(coef(fit)); print(confint(fit,level=.95)); cat("r2",1-sum(residuals(fit)^2)/sum((f$y-mean(f$y))^2),"\n")
# c037 increasing
d<-read_fx("c037_agonists.csv"); ff<-flat(d,2:5); fp<-flat(d,6:9)
for(z in list(ff,fp)){fit<-fit4(z);print(coef(fit));print(confint(fit))}
# c038 gaussian
d<-read_fx("c038_hormesis.csv"); f<-flat(d,2:5); fitg<-nls(y~A*exp(-((x-mu)^2)/(2*sigma^2)),data=data.frame(f),start=list(A=max(f$y),mu=f$x[which.max(f$y)],sigma=diff(range(f$x))/4),control=nls.control(maxiter=200,tol=1e-6));print(coef(fitg));print(confint(fitg))
