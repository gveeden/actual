import { send } from '@actual-app/core/platform/client/connection';
import * as monthUtils from '@actual-app/core/shared/months';
import { q } from '@actual-app/core/shared/query';
import type { RuleConditionEntity } from '@actual-app/core/types/models';
import * as d from 'date-fns';
import keyBy from 'lodash/keyBy';

import { runAll } from '#components/reports/util';
import type { useSpreadsheet } from '#hooks/useSpreadsheet';

export type FutureMoneyData = {
  currentBalance: number;
  projectionStartMonth: string;
  monthlyAverageIncome: number;
  monthlyAverageExpenses: number;
  monthlyAverageChange: number;
  currentMonthActual?: {
    month: string;
    income: number;
    expenses: number;
    actualBalance: number;
  };
  todayMonthActualIncome?: {
    month: string;
    income: number;
  };
  graphData: Array<{
    x: string;
    y: number;
    isProjection: boolean;
    date: Date;
    income?: number;
    expenses?: number;
    change?: number;
  }>;
  monthlyDetails?: Array<{
    month: string;
    income: number;
    expenses: number;
    change: number;
    isCompleted: boolean;
  }>;
};

export function applyFutureMoneyProjection(
  baseData: FutureMoneyData,
  {
    projectionMonths = 6,
    useManualIncome = false,
    manualIncomeOverrides = {},
  }: {
    projectionMonths?: number;
    useManualIncome?: boolean;
    manualIncomeOverrides?: Record<number, number>;
  },
): FutureMoneyData {
  let historicalPoints = baseData.graphData.filter(d => !d.isProjection);
  let monthlyDetails = baseData.monthlyDetails;
  let effectiveCurrentBalance = baseData.currentBalance;

  if (baseData.currentMonthActual) {
    const {
      month: currentMonthKey,
      income: actualIncome,
      expenses: actualExpenses,
      actualBalance,
    } = baseData.currentMonthActual;
    const manualCurrentIncome = manualIncomeOverrides[0];
    const effectiveCurrentIncome =
      useManualIncome && manualCurrentIncome != null
        ? Math.max(actualIncome, manualCurrentIncome)
        : Math.max(actualIncome, baseData.monthlyAverageIncome);
    const incomeDelta = effectiveCurrentIncome - actualIncome;
    const adjustedCurrentBalance = actualBalance + incomeDelta;

    effectiveCurrentBalance = adjustedCurrentBalance;

    historicalPoints = historicalPoints.map(point => {
      if (monthUtils.monthFromDate(point.date) !== currentMonthKey) {
        return point;
      }
      return {
        ...point,
        y: Math.round(adjustedCurrentBalance),
        income: effectiveCurrentIncome,
        expenses: actualExpenses,
        change: effectiveCurrentIncome + actualExpenses,
      };
    });

    if (monthlyDetails) {
      monthlyDetails = monthlyDetails.map(detail => {
        if (detail.month !== currentMonthKey) {
          return detail;
        }
        return {
          ...detail,
          income: effectiveCurrentIncome,
          expenses: actualExpenses,
          change: effectiveCurrentIncome + actualExpenses,
        };
      });
    }
  }

  const projectedPoints: FutureMoneyData['graphData'] = [];
  let projectedBalance = effectiveCurrentBalance;
  const startMonthDate = d.parseISO(baseData.projectionStartMonth + '-01');

  for (let i = 1; i <= projectionMonths; i++) {
    const projectionDate = d.addMonths(startMonthDate, i);
    const projectionMonthKey = monthUtils.monthFromDate(projectionDate);
    const manualIncome = manualIncomeOverrides[i];
    const actualIncomeForCurrentMonth =
      baseData.todayMonthActualIncome?.month === projectionMonthKey
        ? baseData.todayMonthActualIncome.income
        : undefined;
    const monthlyIncome =
      useManualIncome && manualIncome != null
        ? actualIncomeForCurrentMonth != null
          ? Math.max(actualIncomeForCurrentMonth, manualIncome)
          : manualIncome
        : baseData.monthlyAverageIncome;
    const monthlyChange = monthlyIncome + baseData.monthlyAverageExpenses;

    projectedBalance += monthlyChange;
    projectedPoints.push({
      x: d.format(projectionDate, "MMM ''yy"),
      y: Math.round(projectedBalance),
      isProjection: true,
      date: projectionDate,
      income: monthlyIncome,
      expenses: baseData.monthlyAverageExpenses,
      change: monthlyChange,
    });
  }

  return {
    ...baseData,
    currentBalance: effectiveCurrentBalance,
    graphData: [...historicalPoints, ...projectedPoints],
    monthlyDetails,
  };
}

export function createFutureMoneySpreadsheet({
  startDate,
  endDate,
  projectionMonths = 6,
  accountIds = [],
  conditions = [],
  conditionsOp = 'and',
  excludePartialMonths = false,
  useManualIncome = false,
  manualIncomeOverrides = {},
  incomeCategoryIds,
  expenseCategoryIds,
}: {
  startDate?: string;
  endDate?: string;
  projectionMonths?: number;
  accountIds?: string[];
  conditions?: RuleConditionEntity[];
  conditionsOp?: 'and' | 'or';
  excludePartialMonths?: boolean;
  useManualIncome?: boolean;
  manualIncomeOverrides?: Record<number, number>;
  incomeCategoryIds?: string[];
  expenseCategoryIds?: string[];
}) {
  return async (
    spreadsheet: ReturnType<typeof useSpreadsheet>,
    setData: (data: FutureMoneyData) => void,
  ) => {
    const plainConditions = conditions.filter(cond => !cond.customName);
    const accountConditions = plainConditions.filter(
      cond => cond.field === 'account',
    );
    const hasNonAccountConditions = plainConditions.some(
      cond => cond.field !== 'account',
    );
    const shouldRestrictBalanceAccounts =
      accountConditions.length > 0 &&
      (!hasNonAccountConditions || conditionsOp === 'and');

    const [{ filters }, { filters: balanceAccountFilters }] = await Promise.all(
      [
        send('make-filters-from-conditions', {
          conditions: plainConditions,
        }),
        shouldRestrictBalanceAccounts
          ? send('make-filters-from-conditions', {
              conditions: accountConditions,
            })
          : Promise.resolve({ filters: [] }),
      ],
    );
    const conditionsOpKey = conditionsOp === 'or' ? '$or' : '$and';

    const currentMonth = endDate
      ? monthUtils.monthFromDate(endDate)
      : monthUtils.currentMonth();

    const historyStartMonth = startDate
      ? monthUtils.monthFromDate(startDate)
      : monthUtils.subMonths(currentMonth, 5);
    const historyEndMonth = currentMonth;

    const historyStart = monthUtils.firstDayOfMonth(historyStartMonth);
    const historyEnd = monthUtils.lastDayOfMonth(historyEndMonth);

    // Queries
    const balanceFilter = {
      ...(accountIds.length > 0
        ? { account: { $oneof: accountIds } }
        : {}),
    };

    const incomeExpenseFilter = {
      ...(accountIds.length > 0
        ? { account: { $oneof: accountIds } }
        : { 'account.offbudget': false }),
    };

    const applyBalanceFilters = (query: ReturnType<typeof q>) =>
      balanceAccountFilters.length > 0
        ? query.filter({ [conditionsOpKey]: balanceAccountFilters })
        : query;

    const applyTransactionFilters = (query: ReturnType<typeof q>) =>
      filters.length > 0
        ? query.filter({ [conditionsOpKey]: filters })
        : query;

    const currentBalanceQuery = applyBalanceFilters(q('transactions'))
      .filter({
        ...balanceFilter,
        date: { $lte: historyEnd },
      })
      .calculate({ $sum: '$amount' });

    const startingBalanceQuery = applyBalanceFilters(q('transactions'))
      .filter({ ...balanceFilter, date: { $lt: historyStart } })
      .calculate({ $sum: '$amount' });

    const historyBalancesQuery = applyBalanceFilters(q('transactions'))
      .filter({
        ...balanceFilter,
        date: { $gte: historyStart, $lte: historyEnd },
      })
      .groupBy({ $month: '$date' })
      .select([{ date: { $month: '$date' } }, { amount: { $sum: '$amount' } }]);

    const todayMonth = monthUtils.currentMonth();
    const isTodayInHistoryRange =
      todayMonth >= historyStartMonth && todayMonth <= historyEndMonth;

    const hasEmptyIncomeCategories =
      incomeCategoryIds !== undefined && incomeCategoryIds.length === 0;
    const hasEmptyExpenseCategories =
      expenseCategoryIds !== undefined && expenseCategoryIds.length === 0;

    const queries = [
      currentBalanceQuery,
      startingBalanceQuery,
      historyBalancesQuery,
    ];
    let incomeQueryIdx = -1;
    let expenseQueryIdx = -1;
    let todayIncomeQueryIdx = -1;

    if (!hasEmptyIncomeCategories) {
      let historyMonthlyIncomeQuery = applyTransactionFilters(
        q('transactions'),
      ).filter({
        ...incomeExpenseFilter,
        'payee.transfer_acct': null,
        date: { $gte: historyStart, $lte: historyEnd },
        amount: { $gt: 0 },
      });
      if (incomeCategoryIds !== undefined) {
        historyMonthlyIncomeQuery = historyMonthlyIncomeQuery.filter({
          category: { $oneof: incomeCategoryIds },
        });
      }
      incomeQueryIdx = queries.length;
      queries.push(
        historyMonthlyIncomeQuery
          .groupBy({ $month: '$date' })
          .select([
            { date: { $month: '$date' } },
            { amount: { $sum: '$amount' } },
          ]),
      );

      if (!isTodayInHistoryRange) {
        let todayIncomeQuery = applyTransactionFilters(
          q('transactions'),
        ).filter({
          ...incomeExpenseFilter,
          'payee.transfer_acct': null,
          date: {
            $gte: monthUtils.firstDayOfMonth(todayMonth),
            $lte: monthUtils.lastDayOfMonth(todayMonth),
          },
          amount: { $gt: 0 },
        });
        if (incomeCategoryIds !== undefined) {
          todayIncomeQuery = todayIncomeQuery.filter({
            category: { $oneof: incomeCategoryIds },
          });
        }
        todayIncomeQueryIdx = queries.length;
        queries.push(todayIncomeQuery.calculate({ $sum: '$amount' }));
      }
    }

    if (!hasEmptyExpenseCategories) {
      let historyMonthlyExpenseQuery = applyTransactionFilters(
        q('transactions'),
      ).filter({
        ...incomeExpenseFilter,
        'payee.transfer_acct': null,
        date: { $gte: historyStart, $lte: historyEnd },
        amount: { $lt: 0 },
      });
      if (expenseCategoryIds !== undefined) {
        historyMonthlyExpenseQuery = historyMonthlyExpenseQuery.filter({
          category: { $oneof: expenseCategoryIds },
        });
      }
      expenseQueryIdx = queries.length;
      queries.push(
        historyMonthlyExpenseQuery
          .groupBy({ $month: '$date' })
          .select([
            { date: { $month: '$date' } },
            { amount: { $sum: '$amount' } },
          ]),
      );
    }

    return runAll(queries, data => {
      const currentBalance = data[0] || 0;
      const startingBalance = data[1] || 0;
      const historicalMonthlyChanges = keyBy(data[2], 'date');
      const historicalMonthlyIncome = keyBy(
        incomeQueryIdx >= 0 ? data[incomeQueryIdx] : [],
        'date',
      );
      const historicalMonthlyExpenses = keyBy(
        expenseQueryIdx >= 0 ? data[expenseQueryIdx] : [],
        'date',
      );
      const todayMonthActualIncome = {
        month: todayMonth,
        income: isTodayInHistoryRange
          ? historicalMonthlyIncome[todayMonth]?.amount || 0
          : todayIncomeQueryIdx >= 0
            ? data[todayIncomeQueryIdx] || 0
            : 0,
      };

      const graphData: FutureMoneyData['graphData'] = [];
      const monthlyDetails: NonNullable<FutureMoneyData['monthlyDetails']> = [];

      let totalIncome = 0;
      let totalExpenses = 0;
      let completedMonthCount = 0;
      let completedOnlyIncome = 0;
      let completedOnlyCount = 0;
      let currentMonthActual: FutureMoneyData['currentMonthActual'];

      // 1. History
      let runningBalance = startingBalance;
      let lastIncludedMonth = monthUtils.subMonths(historyStartMonth, 1);
      let lastIncludedBalance = startingBalance;
      const historyMonths = monthUtils.rangeInclusive(
        historyStartMonth,
        historyEndMonth,
      );

      historyMonths.forEach(month => {
        const inc = historicalMonthlyIncome[month]?.amount || 0;
        const exp = historicalMonthlyExpenses[month]?.amount || 0;
        const isCompleted = month < todayMonth;
        const includeMonth = isCompleted || !excludePartialMonths;

        monthlyDetails.push({
          month,
          income: inc,
          expenses: exp,
          change: inc + exp,
          isCompleted: includeMonth,
        });

        if (historicalMonthlyChanges[month]) {
          runningBalance += historicalMonthlyChanges[month].amount;
        }

        if (isCompleted) {
          completedOnlyIncome += inc;
          completedOnlyCount++;
        }

        if (includeMonth) {
          totalIncome += inc;
          totalExpenses += exp;
          completedMonthCount++;
          lastIncludedMonth = month;
          lastIncludedBalance = runningBalance;

          if (!excludePartialMonths && month === todayMonth) {
            currentMonthActual = {
              month,
              income: inc,
              expenses: exp,
              actualBalance: runningBalance,
            };
          }

          const date = d.parseISO(month + '-01');
          graphData.push({
            x: d.format(date, "MMM ''yy"),
            y: Math.round(runningBalance),
            isProjection: false,
            date,
            income: inc,
            expenses: exp,
            change: inc + exp,
          });
        }
      });

      const safeMonths = Math.max(1, completedMonthCount);
      const monthlyAverageIncome =
        completedOnlyCount > 0
          ? Math.round(completedOnlyIncome / completedOnlyCount)
          : Math.round(totalIncome / safeMonths);
      const monthlyAverageExpenses = Math.round(totalExpenses / safeMonths);
      const monthlyAverageChange =
        monthlyAverageIncome + monthlyAverageExpenses;

      const effectiveCurrentBalance = excludePartialMonths
        ? lastIncludedBalance
        : currentBalance;
      const projectionStartMonth = excludePartialMonths
        ? lastIncludedMonth
        : currentMonth;

      const baseData: FutureMoneyData = {
        currentBalance: effectiveCurrentBalance,
        projectionStartMonth,
        monthlyAverageIncome,
        monthlyAverageExpenses,
        monthlyAverageChange,
        currentMonthActual,
        todayMonthActualIncome,
        graphData,
        monthlyDetails,
      };

      setData(
        applyFutureMoneyProjection(baseData, {
          projectionMonths,
          useManualIncome,
          manualIncomeOverrides,
        }),
      );
    });
  };
}
