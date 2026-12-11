const ganache=require('ganache'),{ethers}=require('ethers'),fs=require('fs'),path=require('path');
const A=n=>JSON.parse(fs.readFileSync(path.join(__dirname,'..','build',`${n}.json`)));
const E=x=>ethers.parseEther(String(x));
let pass=0,fail=0;
async function t(name,fn){try{await fn();pass++;console.log('PASS',name)}catch(e){fail++;console.log('FAIL',name,'-',e.shortMessage||e.message)}}
let IFACES=[];
function errName(e){const raw=e.data||e.info?.error?.data||e.error?.data;const d=typeof raw==='string'?raw:raw?.result;if(!d||typeof d!=='string'||d.length<10)return null;for(const i of IFACES){try{const p=i.parseError(d);if(p)return p.name}catch(_){}}return 'unknown:'+d.slice(0,10)}
async function reverts(p,err){let reverted=false,name=null;try{await (await p).wait?.();}catch(e){reverted=true;name=errName(e);}
 if(!reverted)throw new Error('expected revert'+(err?' '+err:''));
 if(err&&name!==err)throw new Error(`expected ${err}, got ${name}`)}
const near=(a,b,tol=E('0.01'))=>{const d=a>b?a-b:b-a;if(d>tol)throw new Error(`${ethers.formatEther(a)} != ${ethers.formatEther(b)}`)};
(async()=>{
 const g=ganache.provider({logging:{quiet:true},chain:{hardfork:'shanghai'},wallet:{totalAccounts:4}});
 const prov=new ethers.BrowserProvider(g);
 // ganache estimates gas against a slightly different block time than the one the tx is mined in after evm_increaseTime;
 // add headroom so a tight estimate never makes a valid tx run out of gas.
 const _est=prov.estimateGas.bind(prov);prov.estimateGas=async tx=>(await _est(tx))*15n/10n;const [own,alice,bob,eve]=await Promise.all([0,1,2,3].map(i=>prov.getSigner(i)));
 const warp=async s=>{await prov.send('evm_increaseTime',[s]);await prov.send('evm_mine',[])};
 const dep=async(n,s,...a)=>{const f=new ethers.ContractFactory(A(n).abi,A(n).bytecode,s);const c=await f.deploy(...a);await c.waitForDeployment();return c};
 const DUR=7*24*3600;
 IFACES=[new ethers.Interface(A('SimpleStaking').abi),new ethers.Interface(A('MockERC20').abi)];
 async function setup(same=false){
  const stk=await dep('MockERC20',own,'Stake','STK');const rwd=same?stk:await dep('MockERC20',own,'Reward','RWD');
  const pool=await dep('SimpleStaking',own,await own.getAddress(),await stk.getAddress(),await rwd.getAddress(),DUR);
  for(const u of [alice,bob]){await (await stk.mint(await u.getAddress(),E(1000))).wait();await (await stk.connect(u).approve(await pool.getAddress(),ethers.MaxUint256)).wait()}
  return {stk,rwd,pool};
 }
 const fund=async(c,amt)=>{await (await c.rwd.mint(await c.pool.getAddress(),E(amt))).wait();await (await c.pool.notifyRewardAmount(E(amt))).wait()};

 await t('single staker gets ~all rewards over the period',async()=>{const c=await setup();await (await c.pool.connect(alice).stake(E(100))).wait();await fund(c,700);await warp(DUR+10);
  await (await c.pool.connect(alice).getReward()).wait();near(await c.rwd.balanceOf(await alice.getAddress()),E(700),E('0.1'))});
 await t('two stakers split by stake size (1:3)',async()=>{const c=await setup();await (await c.pool.connect(alice).stake(E(100))).wait();await (await c.pool.connect(bob).stake(E(300))).wait();await fund(c,700);await warp(DUR+10);
  near(await c.pool.earned(await alice.getAddress()),E(175),E('0.1'));near(await c.pool.earned(await bob.getAddress()),E(525),E('0.1'))});
 await t('late joiner earns only from join time',async()=>{const c=await setup();await (await c.pool.connect(alice).stake(E(100))).wait();await fund(c,700);await warp(DUR/2);await (await c.pool.connect(bob).stake(E(100))).wait();await warp(DUR);
  near(await c.pool.earned(await alice.getAddress()),E(525),E('0.5'));near(await c.pool.earned(await bob.getAddress()),E(175),E('0.5'))});
 await t('withdraw returns exact stake; exit pays all',async()=>{const c=await setup();await (await c.pool.connect(alice).stake(E(100))).wait();await fund(c,70);await warp(DUR);await (await c.pool.connect(alice).exit()).wait();
  if(await c.stk.balanceOf(await alice.getAddress())!==E(1000))throw new Error('stake not returned');near(await c.rwd.balanceOf(await alice.getAddress()),E(70),E('0.01'))});
 await t('cannot withdraw more than own balance',async()=>{const c=await setup();await (await c.pool.connect(alice).stake(E(100))).wait();await (await c.pool.connect(bob).stake(E(100))).wait();await reverts(c.pool.connect(alice).withdraw(E(101)),'Panic')});
 await t('owner cannot fund more than contract holds',async()=>{const c=await setup();await (await c.rwd.mint(await c.pool.getAddress(),E(10))).wait();await reverts(c.pool.notifyRewardAmount(E(100)),'RewardTooHigh')});
 await t('only owner can notify / pause / recover',async()=>{const c=await setup();await reverts(c.pool.connect(eve).notifyRewardAmount(E(1)),'OwnableUnauthorizedAccount');await reverts(c.pool.connect(eve).pause(),'OwnableUnauthorizedAccount');await reverts(c.pool.connect(eve).recoverERC20(await c.rwd.getAddress(),1),'OwnableUnauthorizedAccount');await reverts(c.pool.connect(eve).setRewardsDuration(1),'OwnableUnauthorizedAccount')});
 await t('owner cannot recover the staking token',async()=>{const c=await setup();await (await c.pool.connect(alice).stake(E(100))).wait();await reverts(c.pool.recoverERC20(await c.stk.getAddress(),E(100)),'CannotRecoverStakingToken')});
 await t('owner cannot recover rewards still owed, can recover the surplus',async()=>{const c=await setup();await (await c.pool.connect(alice).stake(E(100))).wait();await (await c.rwd.mint(await c.pool.getAddress(),E(50))).wait();await fund(c,700);
  await reverts(c.pool.recoverERC20(await c.rwd.getAddress(),E(51)),'CannotRecoverOwedRewards');await (await c.pool.recoverERC20(await c.rwd.getAddress(),E(50))).wait();await warp(DUR+10);
  await (await c.pool.connect(alice).getReward()).wait();near(await c.rwd.balanceOf(await alice.getAddress()),E(700),E('0.1'))});
 await t('pause blocks stake but not withdraw/claim',async()=>{const c=await setup();await (await c.pool.connect(alice).stake(E(100))).wait();await fund(c,70);await warp(1000);await (await c.pool.pause()).wait();
  await reverts(c.pool.connect(bob).stake(E(1)),'EnforcedPause');await (await c.pool.connect(alice).exit()).wait()});
 await t('top-up mid-period keeps payouts covered',async()=>{const c=await setup();await (await c.pool.connect(alice).stake(E(100))).wait();await fund(c,700);await warp(DUR/2);await fund(c,700);await warp(DUR+10);
  await (await c.pool.connect(alice).getReward()).wait();near(await c.rwd.balanceOf(await alice.getAddress()),E(1400),E('0.5'))});
 await t('same token for stake and reward: stakers always get principal back',async()=>{const c=await setup(true);await (await c.pool.connect(alice).stake(E(100))).wait();await (await c.stk.mint(await c.pool.getAddress(),E(70))).wait();await (await c.pool.notifyRewardAmount(E(70))).wait();
  await reverts(c.pool.notifyRewardAmount(E(100)),'RewardTooHigh');await warp(DUR+10);await (await c.pool.connect(alice).exit()).wait();near(await c.stk.balanceOf(await alice.getAddress()),E(1070),E('0.01'))});
 await t('zero stake reverts',async()=>{const c=await setup();await reverts(c.pool.connect(alice).stake(0),'ZeroAmount')});
 await t('helper self-check: a call that succeeds is NOT counted as revert',async()=>{const c=await setup();let ok=false;try{await reverts(c.pool.connect(alice).stake(E(1)),'ZeroAmount')}catch(e){ok=true}if(!ok)throw new Error('helper broken')});
 await t('exit works after withdrawing all, pays pending reward',async()=>{const c=await setup();await (await c.pool.connect(alice).stake(E(100))).wait();await fund(c,70);await warp(DUR/2);await (await c.pool.connect(alice).withdraw(E(100))).wait();
  await (await c.pool.connect(alice).exit()).wait();near(await c.rwd.balanceOf(await alice.getAddress()),E(35),E('0.01'))});
 await t('rewards for time with nobody staked are recoverable by owner, stakers still paid',async()=>{const c=await setup();await fund(c,700);await warp(DUR/2);await (await c.pool.connect(alice).stake(E(100))).wait();
  await (await c.pool.recoverERC20(await c.rwd.getAddress(),E(349))).wait();await reverts(c.pool.recoverERC20(await c.rwd.getAddress(),E(2)),'CannotRecoverOwedRewards');
  await warp(DUR);await (await c.pool.connect(alice).getReward()).wait();near(await c.rwd.balanceOf(await alice.getAddress()),E(350),E('0.01'))});
 await t('duration cannot change mid-period, can after',async()=>{const c=await setup();await fund(c,70);await reverts(c.pool.setRewardsDuration(100),'PeriodNotFinished');await warp(DUR+1);await (await c.pool.setRewardsDuration(100,{gasLimit:200000})).wait() /* fixed gas: ganache estimateGas runs this at a pre-warp time */;if(await c.pool.rewardsDuration()!==100n)throw new Error('not set')});
 await t('ownership needs accept (2-step)',async()=>{const c=await setup();await (await c.pool.transferOwnership(await bob.getAddress())).wait();if(await c.pool.owner()!==await own.getAddress())throw new Error('moved early');
  await reverts(c.pool.connect(eve).acceptOwnership(),'OwnableUnauthorizedAccount');await (await c.pool.connect(bob).acceptOwnership()).wait();if(await c.pool.owner()!==await bob.getAddress())throw new Error('not moved')});
 await t('total paid never exceeds funded (2 users, mixed actions)',async()=>{const c=await setup();const u=[alice,bob];await (await c.pool.connect(alice).stake(E(10))).wait();await fund(c,1000);
  for(let i=0;i<12;i++){const s=u[i%2];await warp(37000+i*1111);if(i%3===0)await (await c.pool.connect(s).stake(E(7))).wait();else if(i%3===1)await (await c.pool.connect(s).getReward()).wait();else{const b=await c.pool.balanceOf(await s.getAddress());if(b>0n)await (await c.pool.connect(s).withdraw(b/2n||1n)).wait()}}
  await warp(DUR);for(const s of u)await (await c.pool.connect(s).exit()).wait();
  const paid=(await c.rwd.balanceOf(await alice.getAddress()))+(await c.rwd.balanceOf(await bob.getAddress()));if(paid>E(1000))throw new Error('overpaid');
  const left=await c.rwd.balanceOf(await c.pool.getAddress());if(left<await c.pool.rewardsOwed())throw new Error('owed not covered');
  for(const s of u)if(await c.stk.balanceOf(await s.getAddress())!==E(1000))throw new Error('principal lost')});
 await t('fee-on-transfer stake token: credited only what arrived, withdraw works',async()=>{const fee=await dep('FeeERC20',own);const rwd=await dep('MockERC20',own,'Reward','RWD');const pool=await dep('SimpleStaking',own,await own.getAddress(),await fee.getAddress(),await rwd.getAddress(),DUR);
  await (await fee.mint(await alice.getAddress(),E(100))).wait();await (await fee.connect(alice).approve(await pool.getAddress(),ethers.MaxUint256)).wait();await (await pool.connect(alice).stake(E(100))).wait();
  if(await pool.balanceOf(await alice.getAddress())!==E(99))throw new Error('credited wrong');if(await pool.totalStaked()!==await fee.balanceOf(await pool.getAddress()))throw new Error('books != balance');
  await (await pool.connect(alice).withdraw(E(99))).wait()});
 console.log(`\n${pass} passed, ${fail} failed`);process.exit(fail?1:0);
})();
