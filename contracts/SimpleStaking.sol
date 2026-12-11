// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title SimpleStaking
/// @notice Stake one ERC-20, earn another (or the same) ERC-20 at a fixed rate over a reward period.
///         Reward accounting follows the well-known "reward per token" pattern.
/// @dev Design choices:
///      - The owner funds rewards with notifyRewardAmount; the contract checks it actually holds them,
///        so the advertised rate can always be paid.
///      - The owner can never take users' staked tokens: recoverERC20 refuses the staking token,
///        and refuses reward tokens that are still owed.
///      - Ownership moves in two steps (transfer + accept), so it cannot be sent to a wrong address by mistake.
///      - Pause stops new stakes only. Users can always withdraw and claim, even when paused.
contract SimpleStaking is Ownable2Step, Pausable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    IERC20 public immutable stakingToken;
    IERC20 public immutable rewardsToken;

    uint256 public rewardRate;          // reward tokens per second
    uint256 public periodFinish;        // end of the current reward period
    uint256 public rewardsDuration;     // length of the next reward period, in seconds
    uint256 public lastUpdateTime;
    uint256 public rewardPerTokenStored;

    uint256 public totalStaked;
    mapping(address => uint256) public balanceOf;
    mapping(address => uint256) public userRewardPerTokenPaid;
    mapping(address => uint256) public rewards;

    /// @dev Rewards promised but not yet paid. Used so the owner cannot pull them back out.
    uint256 public rewardsOwed;

    event Staked(address indexed user, uint256 amount);
    event Withdrawn(address indexed user, uint256 amount);
    event RewardPaid(address indexed user, uint256 reward);
    event RewardAdded(uint256 reward, uint256 rate, uint256 periodFinish);
    event RewardsDurationUpdated(uint256 duration);
    event Recovered(address token, uint256 amount);

    error ZeroAmount();
    error ZeroAddress();
    error PeriodNotFinished();
    error RewardTooHigh();
    error CannotRecoverStakingToken();
    error CannotRecoverOwedRewards();

    constructor(address owner_, IERC20 stakingToken_, IERC20 rewardsToken_, uint256 duration_) Ownable(owner_) {
        if (address(stakingToken_) == address(0) || address(rewardsToken_) == address(0)) revert ZeroAddress();
        if (duration_ == 0) revert ZeroAmount();
        stakingToken = stakingToken_;
        rewardsToken = rewardsToken_;
        rewardsDuration = duration_;
        emit RewardsDurationUpdated(duration_);
    }

    // ----------------------------------------------------------------- views

    function lastTimeRewardApplicable() public view returns (uint256) {
        return block.timestamp < periodFinish ? block.timestamp : periodFinish;
    }

    function rewardPerToken() public view returns (uint256) {
        if (totalStaked == 0) return rewardPerTokenStored;
        return rewardPerTokenStored + ((lastTimeRewardApplicable() - lastUpdateTime) * rewardRate * 1e18) / totalStaked;
    }

    function earned(address account) public view returns (uint256) {
        return (balanceOf[account] * (rewardPerToken() - userRewardPerTokenPaid[account])) / 1e18 + rewards[account];
    }

    // --------------------------------------------------------------- updates

    modifier updateReward(address account) {
        uint256 rpt = rewardPerToken();
        uint256 applicable = lastTimeRewardApplicable();
        // Time with nobody staked: those rewards are not earned by anyone; release them from "owed".
        if (totalStaked == 0 && applicable > lastUpdateTime) {
            uint256 unearned = (applicable - lastUpdateTime) * rewardRate;
            rewardsOwed = unearned > rewardsOwed ? 0 : rewardsOwed - unearned;
        }
        rewardPerTokenStored = rpt;
        lastUpdateTime = applicable;
        if (account != address(0)) {
            rewards[account] = earned(account);
            userRewardPerTokenPaid[account] = rpt;
        }
        _;
    }

    // ------------------------------------------------------------ user calls

    function stake(uint256 amount) external nonReentrant whenNotPaused updateReward(msg.sender) {
        if (amount == 0) revert ZeroAmount();
        // Measure what actually arrived, so fee-on-transfer tokens cannot inflate balances.
        uint256 before = stakingToken.balanceOf(address(this));
        stakingToken.safeTransferFrom(msg.sender, address(this), amount);
        uint256 received = stakingToken.balanceOf(address(this)) - before;
        if (received == 0) revert ZeroAmount();
        totalStaked += received;
        balanceOf[msg.sender] += received;
        emit Staked(msg.sender, received);
    }

    function withdraw(uint256 amount) public nonReentrant updateReward(msg.sender) {
        if (amount == 0) revert ZeroAmount();
        totalStaked -= amount;
        balanceOf[msg.sender] -= amount; // reverts on underflow if amount > balance
        stakingToken.safeTransfer(msg.sender, amount);
        emit Withdrawn(msg.sender, amount);
    }

    function getReward() public nonReentrant updateReward(msg.sender) {
        uint256 reward = rewards[msg.sender];
        if (reward > 0) {
            rewards[msg.sender] = 0;
            rewardsOwed = reward > rewardsOwed ? 0 : rewardsOwed - reward;
            rewardsToken.safeTransfer(msg.sender, reward);
            emit RewardPaid(msg.sender, reward);
        }
    }

    function exit() external {
        uint256 bal = balanceOf[msg.sender];
        if (bal > 0) withdraw(bal);
        getReward();
    }

    // ----------------------------------------------------------- owner calls

    /// @notice Start or extend a reward period. Send the reward tokens to this contract first.
    function notifyRewardAmount(uint256 reward) external onlyOwner updateReward(address(0)) {
        if (reward == 0) revert ZeroAmount();
        uint256 accruedBefore = _accruedUnclaimed(); // uses the old rate
        if (block.timestamp >= periodFinish) {
            rewardRate = reward / rewardsDuration;
        } else {
            uint256 leftover = (periodFinish - block.timestamp) * rewardRate;
            rewardRate = (reward + leftover) / rewardsDuration;
        }
        if (rewardRate == 0) revert ZeroAmount();

        // The contract must hold enough for rewards already earned plus the full new period.
        uint256 balance = rewardsToken.balanceOf(address(this));
        if (address(rewardsToken) == address(stakingToken)) balance -= totalStaked;
        uint256 accrued = accruedBefore;
        uint256 newlyOwed = rewardRate * rewardsDuration;
        if (accrued + newlyOwed > balance) revert RewardTooHigh();
        rewardsOwed = accrued + newlyOwed;

        lastUpdateTime = block.timestamp;
        periodFinish = block.timestamp + rewardsDuration;
        emit RewardAdded(reward, rewardRate, periodFinish);
    }

    function setRewardsDuration(uint256 duration) external onlyOwner {
        if (block.timestamp <= periodFinish) revert PeriodNotFinished();
        if (duration == 0) revert ZeroAmount();
        rewardsDuration = duration;
        emit RewardsDurationUpdated(duration);
    }

    function pause() external onlyOwner { _pause(); }
    function unpause() external onlyOwner { _unpause(); }

    /// @notice Recover tokens sent here by mistake. Never the staking token, never rewards still owed.
    function recoverERC20(address token, uint256 amount) external onlyOwner updateReward(address(0)) {
        if (token == address(stakingToken)) revert CannotRecoverStakingToken();
        if (token == address(rewardsToken)) {
            uint256 bal = rewardsToken.balanceOf(address(this));
            uint256 free = bal > rewardsOwed ? bal - rewardsOwed : 0;
            if (amount > free) revert CannotRecoverOwedRewards();
        }
        IERC20(token).safeTransfer(owner(), amount);
        emit Recovered(token, amount);
    }

    // -------------------------------------------------------------- internal

    /// @dev Rewards already earned by users but not yet claimed, as of now (period accounting updated).
    ///      Equals rewardsOwed minus what the current period still has left to stream.
    function _accruedUnclaimed() internal view returns (uint256) {
        uint256 remainingStream = block.timestamp < periodFinish ? (periodFinish - block.timestamp) * rewardRate : 0;
        return rewardsOwed > remainingStream ? rewardsOwed - remainingStream : 0;
    }
}
