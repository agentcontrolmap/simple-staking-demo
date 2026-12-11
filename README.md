# SimpleStaking

[![test](https://github.com/agentcontrolmap/simple-staking-demo/actions/workflows/test.yml/badge.svg)](https://github.com/agentcontrolmap/simple-staking-demo/actions/workflows/test.yml)

A compact ERC-20 staking contract. Users stake one token and earn rewards in another token (or the same one), streamed at a fixed rate over a reward period.

Reward accounting uses the reward-per-token model of the widely forked Synthetix `StakingRewards` contract. Access control, pausing, reentrancy protection and safe transfers come from OpenZeppelin Contracts 5.1.

> Demo project. The contract is covered by the tests below but has not had an external audit.

## How it works

| Function | Who | What it does |
|---|---|---|
| `stake(amount)` | user | Deposits staking tokens. Blocked while paused. |
| `withdraw(amount)` | user | Returns staked tokens. Works while paused. |
| `getReward()` | user | Pays out earned rewards. Works while paused. |
| `exit()` | user | Withdraws the whole stake and pays rewards in one call. |
| `earned(account)` | anyone | Rewards earned so far by an account. |
| `notifyRewardAmount(reward)` | owner | Starts a reward period, or tops up the current one. Send the reward tokens to the contract first. |
| `setRewardsDuration(seconds)` | owner | Length of the next period. Only after the current period ends. |
| `pause()` / `unpause()` | owner | Stops or resumes new stakes. |
| `recoverERC20(token, amount)` | owner | Returns tokens sent by mistake, within the limits below. |

Rewards are split by stake size and time staked. Someone who stakes twice as much for the same time earns twice as much.

## Safety choices

- **Funded rewards only.** `notifyRewardAmount` reverts unless the contract holds enough to pay everything already earned plus the whole new period.
- **Owner cannot take user funds.** `recoverERC20` refuses the staking token and refuses reward tokens that are still owed to stakers.
- **Same token for stake and reward is safe.** Staked deposits are never counted as reward budget.
- **Unearned rewards go back to the owner.** Rewards for time when nobody was staked are not owed to anyone and can be recovered. Rewards already earned cannot.
- **Withdrawals are never blocked.** Pause stops new stakes only.
- **Fee-on-transfer tokens.** A stake is credited by the amount that actually arrived.
- **Two-step ownership.** A new owner must accept, so ownership cannot be sent to a wrong address by mistake.

## Tests

```
npm install
npm test
```

20 tests run on a local chain (ganache). Every failure case checks the exact error, not only that the call reverted.

Covered: one and several stakers, late joiner, exact return of principal, withdrawing more than staked, underfunded reward period, access control, recovery limits, recovery of unearned rewards, pause behaviour, top-up during a period, same token for stake and reward, `exit()` after a full withdrawal, reward duration rules, two-step ownership, fee-on-transfer staking token, and a mixed run of stakes, claims and withdrawals that checks total payouts never exceed funding and every staker gets their principal back.

## Deploy

Constructor: `SimpleStaking(owner, stakingToken, rewardsToken, rewardsDurationSeconds)`

1. Deploy the contract.
2. Send reward tokens to the contract address.
3. Call `notifyRewardAmount(amount)` from the owner account.

## Layout

```
contracts/SimpleStaking.sol      the staking contract
contracts/test/                  mock tokens used by the tests
scripts/compile.js               compiles with solc 0.8.24
test/staking.test.js             tests
```

## License

MIT
